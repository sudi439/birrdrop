import { formatCustomerEtb, resolveCustomerSellingPrice } from "../utils/pricing.js";

/**
 * Strip emojis and normalize special Unicode characters to plain ASCII so jsPDF's
 * built-in Helvetica / Courier fonts never render garbled symbols.
 */
export function sanitizePdfText(value, fallback = "-") {
  if (value === null || value === undefined) return fallback;
  const cleaned = String(value)
    .replace(/[\u2013\u2014\u2212]/g, "-")
    .replace(/[\u00B7\u2022\u2023\u25E6]/g, " | ")
    .replace(/[\u2018\u2019\u201A]/g, "'")
    .replace(/[\u201C\u201D\u201E]/g, '"')
    .replace(/\u2026/g, "...")
    .replace(/\u00A0/g, " ")
    // Remove all non-ASCII characters (emojis, pictographs, unsupported glyphs)
    .replace(/[^\x20-\x7E]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned || fallback;
}

export function formatPdfPrice(priceEtb, compareAtPriceEtb = null) {
  const active = Number(priceEtb || 0);
  if (!Number.isFinite(active) || active <= 0) return "-";
  const activeText = formatCustomerEtb(active);
  const compare = Number(compareAtPriceEtb || 0);
  if (Number.isFinite(compare) && compare > active) {
    return `${activeText} (was ${formatCustomerEtb(compare)})`;
  }
  return activeText;
}

export function formatPdfAvailability(row) {
  const n = Math.max(0, Math.floor(Number(row?.stock) || 0));
  const inStock = row?.inStock !== false && n > 0;
  if (!inStock) return "Out of Stock";
  return `In Stock (${n.toLocaleString("en-US")})`;
}

function formatDateStamp(iso) {
  const d = iso ? new Date(iso) : new Date();
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd}`;
}

function formatPrettyDateTime(iso) {
  const d = iso ? new Date(iso) : new Date();
  try {
    return sanitizePdfText(
      d.toLocaleString("en-US", {
        year: "numeric",
        month: "short",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit"
      })
    );
  } catch {
    return sanitizePdfText(d.toISOString());
  }
}

/**
 * Pure transformer converting live server price-list payload into clean,
 * customer-facing category groups using the exact shared storefront pricing helper.
 * Exported for automated 1-for-1 storefront-vs-PDF parity verification.
 */
export function buildPriceListPdfData(report) {
  const rawGroups = Array.isArray(report?.groups) ? report.groups : [];
  const seenOptionKeys = new Set();
  const byCategory = new Map();
  const seenProductIds = new Set();
  let inStockRows = 0;
  let outOfStockRows = 0;

  for (const grp of rawGroups) {
    for (const row of grp?.rows || []) {
      if (!row) continue;
      // Never export hidden or disabled products in the customer price list
      if (row.visible === false) continue;

      const optionKey =
        row.optionKey ||
        (row.packageId ? `${row.productId}::${row.packageId}` : String(row.productId || row.displayName));
      if (seenOptionKeys.has(optionKey)) continue;
      seenOptionKeys.add(optionKey);

      // Shared single-source-of-truth customer selling price (never raw supplier cost)
      const resolved = resolveCustomerSellingPrice(
        {
          priceEtb: row.sellingPriceEtb ?? row.retailEtb ?? row.priceEtb,
          compareAtPriceEtb: row.compareAtPriceEtb,
          salePriceEtb: row.salePriceEtb
        },
        null
      );

      const stock = Math.max(0, Math.floor(Number(row.stock) || 0));
      const inStock = row.inStock !== false && stock > 0;
      if (inStock) inStockRows++;
      else outOfStockRows++;
      if (row.productId) seenProductIds.add(String(row.productId));

      const categoryLabel = sanitizePdfText(row.category, "Digital Products");
      if (!byCategory.has(categoryLabel)) {
        byCategory.set(categoryLabel, {
          category: categoryLabel,
          productIds: new Set(),
          rows: []
        });
      }
      const bucket = byCategory.get(categoryLabel);
      if (row.productId) bucket.productIds.add(String(row.productId));

      const cleanTitle = sanitizePdfText(row.displayName || row.productName, "Product");
      bucket.rows.push({
        optionKey,
        productId: row.productId,
        packageId: row.packageId || null,
        displayName: cleanTitle,
        category: categoryLabel,
        priceEtb: resolved.priceEtb,
        compareAtPriceEtb: resolved.compareAtPriceEtb,
        isOnSale: resolved.isOnSale,
        formattedPrice: formatPdfPrice(resolved.priceEtb, resolved.compareAtPriceEtb),
        stock,
        inStock,
        availabilityLabel: formatPdfAvailability({ stock, inStock })
      });
    }
  }

  const categoryGroups = [...byCategory.values()]
    .sort((a, b) => a.category.localeCompare(b.category))
    .map((g) => ({
      category: g.category,
      productCount: g.productIds.size,
      rowCount: g.rows.length,
      rows: g.rows.sort((a, b) => {
        if (a.inStock !== b.inStock) return a.inStock ? -1 : 1;
        const nameCmp = a.displayName.localeCompare(b.displayName);
        if (nameCmp !== 0) return nameCmp;
        return a.priceEtb - b.priceEtb;
      })
    }));

  const totalRows = categoryGroups.reduce((sum, g) => sum + g.rowCount, 0);

  return {
    generatedAt: report?.generatedAt || new Date().toISOString(),
    generatedLabel: formatPrettyDateTime(report?.generatedAt),
    summary: {
      totalProducts: seenProductIds.size,
      totalRows,
      inStockRows,
      outOfStockRows
    },
    groups: categoryGroups
  };
}

/**
 * Generate and download a clean, plain-ASCII, print-ready BirrDrop Live Price List PDF.
 * Every price comes directly from the live storefront pricing helper & fresh no-store API fetch.
 */
export async function downloadSourcePricesPdf(report) {
  const [{ jsPDF }, autoTableMod] = await Promise.all([
    import("jspdf"),
    import("jspdf-autotable")
  ]);
  const autoTable = autoTableMod.default || autoTableMod.autoTable;

  const pdfData = buildPriceListPdfData(report);
  const { summary, groups, generatedAt, generatedLabel } = pdfData;

  const doc = new jsPDF({
    orientation: "portrait",
    unit: "mm",
    format: "a4",
    compress: true
  });

  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const marginX = 14;
  const contentWidth = pageWidth - marginX * 2; // 182mm on A4 portrait

  // Top flat orange-red accent bar
  doc.setFillColor(255, 69, 0); // #FF4500
  doc.rect(0, 0, pageWidth, 2.2, "F");

  // Header Title
  let cursorY = 13;
  doc.setFont("helvetica", "bold");
  doc.setFontSize(16);
  doc.setTextColor(15, 23, 42);
  doc.text("BirrDrop - Live Price List", marginX, cursorY);

  // Meta timestamp line (plain ASCII)
  cursorY += 5.5;
  doc.setFont("helvetica", "normal");
  doc.setFontSize(8.5);
  doc.setTextColor(100, 116, 139);
  doc.text(
    sanitizePdfText(
      `Generated: ${generatedLabel}   |   Currency: ETB   |   Live Storefront Selling Prices`
    ),
    marginX,
    cursorY
  );

  // 4-tile summary KPI strip
  cursorY += 5;
  const boxGap = 3;
  const boxWidth = (contentWidth - boxGap * 3) / 4;
  const boxHeight = 14.5;
  const stats = [
    { label: "LIVE PRODUCTS", value: String(summary.totalProducts) },
    { label: "PACKAGES / OPTIONS", value: String(summary.totalRows) },
    { label: "IN STOCK", value: String(summary.inStockRows), color: [22, 163, 74] },
    { label: "OUT OF STOCK", value: String(summary.outOfStockRows), color: [220, 38, 38] }
  ];

  stats.forEach((stat, idx) => {
    const x = marginX + idx * (boxWidth + boxGap);
    doc.setFillColor(248, 250, 252);
    doc.setDrawColor(226, 232, 240);
    doc.setLineWidth(0.3);
    doc.roundedRect(x, cursorY, boxWidth, boxHeight, 1.5, 1.5, "FD");

    doc.setFont("helvetica", "bold");
    doc.setFontSize(6.5);
    doc.setTextColor(100, 116, 139);
    doc.text(stat.label, x + 3, cursorY + 4.8);

    doc.setFont("helvetica", "bold");
    doc.setFontSize(11.5);
    const [r, g, b] = stat.color || [15, 23, 42];
    doc.setTextColor(r, g, b);
    doc.text(stat.value, x + 3, cursorY + 11.4);
  });

  cursorY += boxHeight + 7;

  if (groups.length === 0) {
    doc.setFont("helvetica", "normal");
    doc.setFontSize(10);
    doc.setTextColor(100, 116, 139);
    doc.text("No live storefront products available for export.", marginX, cursorY + 4);
  } else {
    for (let gIdx = 0; gIdx < groups.length; gIdx++) {
      const group = groups[gIdx];
      if (cursorY > pageHeight - 36) {
        doc.addPage();
        cursorY = 16;
      }

      // Category Section Bar
      doc.setFillColor(241, 245, 249);
      doc.setDrawColor(203, 213, 225);
      doc.setLineWidth(0.3);
      doc.roundedRect(marginX, cursorY, contentWidth, 7.5, 1.2, 1.2, "FD");

      doc.setFont("helvetica", "bold");
      doc.setFontSize(9.5);
      doc.setTextColor(15, 23, 42);
      doc.text(group.category, marginX + 3.5, cursorY + 5.1);

      doc.setFont("helvetica", "normal");
      doc.setFontSize(8);
      doc.setTextColor(100, 116, 139);
      const groupMeta = `${group.productCount} ${
        group.productCount === 1 ? "product" : "products"
      } | ${group.rowCount} ${group.rowCount === 1 ? "option" : "options"}`;
      doc.text(groupMeta, marginX + contentWidth - 3.5, cursorY + 5.1, { align: "right" });

      cursorY += 9.5;

      const bodyRows = group.rows.map((row) => [
        row.displayName,
        row.formattedPrice,
        row.availabilityLabel
      ]);

      autoTable(doc, {
        startY: cursorY,
        margin: { left: marginX, right: marginX, top: 14, bottom: 14 },
        showHead: "everyPage",
        rowPageBreak: "avoid",
        head: [["Product & Variant / Package", "Price (ETB)", "Availability"]],
        body: bodyRows,
        theme: "grid",
        styles: {
          font: "helvetica",
          fontSize: 8.4,
          cellPadding: { top: 2.5, right: 3, bottom: 2.5, left: 3 },
          textColor: [15, 23, 42],
          lineColor: [226, 232, 240],
          lineWidth: 0.2,
          overflow: "linebreak",
          valign: "middle"
        },
        headStyles: {
          fillColor: [22, 22, 26], // #16161A
          textColor: [255, 255, 255],
          fontStyle: "bold",
          fontSize: 7.8,
          halign: "left"
        },
        alternateRowStyles: {
          fillColor: [248, 250, 252]
        },
        columnStyles: {
          0: { cellWidth: 102, halign: "left" },
          1: { cellWidth: 46, halign: "right", font: "courier", fontStyle: "bold" },
          2: { cellWidth: 34, halign: "right", font: "courier", fontStyle: "bold" }
        },
        didParseCell: (hookData) => {
          if (hookData.section === "head" && hookData.column.index >= 1) {
            hookData.cell.styles.halign = "right";
          }
          if (hookData.section === "body") {
            const rawRow = group.rows[hookData.row.index];
            if (!rawRow) return;
            if (hookData.column.index === 2) {
              hookData.cell.styles.textColor = !rawRow.inStock
                ? [220, 38, 38]
                : rawRow.stock <= 3
                ? [180, 83, 9]
                : [21, 128, 61];
            }
          }
        }
      });

      cursorY = (doc.lastAutoTable?.finalY || cursorY) + 7;
    }
  }

  // Page footer with page numbers on every page
  const totalPages = doc.getNumberOfPages();
  for (let p = 1; p <= totalPages; p++) {
    doc.setPage(p);
    doc.setDrawColor(226, 232, 240);
    doc.setLineWidth(0.25);
    doc.line(marginX, pageHeight - 10, pageWidth - marginX, pageHeight - 10);

    doc.setFont("helvetica", "normal");
    doc.setFontSize(7.5);
    doc.setTextColor(100, 116, 139);
    doc.text(
      `BirrDrop | Live Storefront Price List | Generated: ${generatedLabel}`,
      marginX,
      pageHeight - 6
    );
    doc.text(`Page ${p} of ${totalPages}`, pageWidth - marginX, pageHeight - 6, {
      align: "right"
    });
  }

  const dateStamp = formatDateStamp(generatedAt);
  const filename = `birrdrop-price-list-${dateStamp}.pdf`;
  doc.save(filename);
  return {
    filename,
    totalProducts: summary.totalProducts,
    totalRows: summary.totalRows
  };
}
