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

export function formatPdfUsd(val) {
  if (val === null || val === undefined || val === "" || !Number.isFinite(Number(val))) {
    return "-";
  }
  const n = Number(val);
  if (n <= 0) return "-";
  if (n < 1) return `$${n.toFixed(4).replace(/0+$/, "").replace(/\.$/, "")}`;
  return `$${n.toFixed(2)}`;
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

export function formatPdfBuyEtb(buyPriceEtb) {
  if (buyPriceEtb === null || buyPriceEtb === undefined || !Number.isFinite(Number(buyPriceEtb))) {
    return "-";
  }
  return formatCustomerEtb(Math.round(Number(buyPriceEtb) * 100) / 100);
}

export function formatPdfProfitEtb(profitEtb) {
  if (profitEtb === null || profitEtb === undefined || !Number.isFinite(Number(profitEtb))) {
    return "-";
  }
  const rounded = Math.round(Number(profitEtb) * 100) / 100;
  const sign = rounded > 0 ? "+" : rounded < 0 ? "-" : "";
  return `${sign}${Math.abs(rounded).toLocaleString("en-US")} ETB`;
}

export function formatPdfMarginPct(marginPct) {
  if (marginPct === null || marginPct === undefined || !Number.isFinite(Number(marginPct))) {
    return "-";
  }
  return `${Number(marginPct).toFixed(1)}%`;
}

export function formatPdfStock(row) {
  const n = Math.max(0, Math.floor(Number(row?.stock) || 0));
  const inStock = row?.inStock !== false && n > 0;
  if (!inStock) return "Out of Stock";
  return `${n.toLocaleString("en-US")} left`;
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

function resolveExchangeRateLabel(report) {
  const beRate = Number(report?.summary?.exchangeRates?.bulkepin || 0);
  const ctRate = Number(report?.summary?.exchangeRates?.cheaptools || 0);
  const fcRate = Number(report?.summary?.exchangeRates?.fazercards || 0);
  const validBe = Number.isFinite(beRate) && beRate > 0 ? beRate : null;
  const validCt = Number.isFinite(ctRate) && ctRate > 0 ? ctRate : null;
  const validFc = Number.isFinite(fcRate) && fcRate > 0 ? fcRate : null;
  const gamesRate = validBe || validFc;

  if (validCt && gamesRate && validCt !== gamesRate) {
    return {
      primaryRate: validCt,
      label: `Exchange Rate: 1 USD = ${validCt.toLocaleString("en-US")} ETB (Games: ${gamesRate.toLocaleString("en-US")} ETB)`
    };
  }
  const activeRate = validCt || gamesRate;
  if (activeRate) {
    return {
      primaryRate: activeRate,
      label: `Exchange Rate: 1 USD = ${activeRate.toLocaleString("en-US")} ETB`
    };
  }
  return {
    primaryRate: null,
    label: "Exchange Rate: Not set"
  };
}

/**
 * Pure transformer converting live server price-list payload into an internal
 * profit report using the exact shared storefront selling-price helper and live
 * dynamic exchange rates from Upstash Redis.
 * Exported for automated 1-for-1 storefront & profit verification.
 */
export function buildPriceListPdfData(report) {
  const rawGroups = Array.isArray(report?.groups) ? report.groups : [];
  const rateInfo = resolveExchangeRateLabel(report);
  const seenOptionKeys = new Set();
  const byCategory = new Map();
  const seenProductIds = new Set();

  let inStockRows = 0;
  let outOfStockRows = 0;
  let profitSumEtb = 0;
  let profitCount = 0;
  const lowProfitItems = [];

  const includeHidden = report?.visibilityFilter === "all";
  for (const grp of rawGroups) {
    for (const row of grp?.rows || []) {
      if (!row) continue;
      if (!includeHidden && row.visible === false) continue;

      const optionKey =
        row.optionKey ||
        (row.packageId
          ? `${row.productId}::${row.packageId}`
          : String(row.productId || row.displayName));
      if (seenOptionKeys.has(optionKey)) continue;
      seenOptionKeys.add(optionKey);

      // Shared single-source-of-truth customer selling price (kept 100% identical to storefront)
      const resolved = resolveCustomerSellingPrice(
        {
          priceEtb: row.sellingPriceEtb ?? row.retailEtb ?? row.priceEtb,
          compareAtPriceEtb: row.compareAtPriceEtb,
          salePriceEtb: row.salePriceEtb
        },
        null
      );
      const sellingPriceEtb = resolved.priceEtb;

      // Dynamic active exchange rate from saved Redis settings (never hardcoded)
      const rowRateRaw = Number(row.exchangeRateEtb);
      const activeRate =
        Number.isFinite(rowRateRaw) && rowRateRaw > 0 ? rowRateRaw : rateInfo.primaryRate;

      const rawUsd = row.buyPriceUsd ?? row.wholesaleUsd;
      const parsedUsd =
        rawUsd !== null && rawUsd !== undefined && rawUsd !== "" ? Number(rawUsd) : NaN;
      const buyPriceUsd = Number.isFinite(parsedUsd) && parsedUsd > 0 ? parsedUsd : null;

      // Buy Price (ETB): strictly wholesaleUSD * activeRate; fallback to saved ETB cost for manual items
      let buyPriceEtb = null;
      if (buyPriceUsd !== null && activeRate !== null) {
        buyPriceEtb = Math.round(buyPriceUsd * activeRate * 100) / 100;
      } else {
        const rawSavedEtb = row.buyPriceEtb ?? row.costEtb;
        const parsedSavedEtb =
          rawSavedEtb !== null && rawSavedEtb !== undefined && rawSavedEtb !== ""
            ? Number(rawSavedEtb)
            : NaN;
        if (Number.isFinite(parsedSavedEtb) && parsedSavedEtb >= 0) {
          buyPriceEtb = Math.round(parsedSavedEtb * 100) / 100;
        }
      }

      // Profit (ETB) = sellingPriceETB - buyPriceETB
      const profitEtb =
        buyPriceEtb !== null ? Math.round((sellingPriceEtb - buyPriceEtb) * 100) / 100 : null;

      // Margin (%) = ((sellingPriceETB - buyPriceETB) / sellingPriceETB) * 100
      const marginPct =
        profitEtb !== null && sellingPriceEtb > 0
          ? Number(((profitEtb / sellingPriceEtb) * 100).toFixed(1))
          : null;

      const isUnderpriced = profitEtb !== null && profitEtb <= 0;

      const stock = Math.max(0, Math.floor(Number(row.stock) || 0));
      const inStock = row.inStock !== false && stock > 0;
      if (inStock) inStockRows++;
      else outOfStockRows++;
      if (row.productId) seenProductIds.add(String(row.productId));

      const cleanTitle = sanitizePdfText(row.displayName || row.productName, "Product");
      if (profitEtb !== null) {
        profitSumEtb += profitEtb;
        profitCount++;
        if (isUnderpriced) {
          lowProfitItems.push({
            optionKey,
            displayName: cleanTitle,
            profitEtb,
            marginPct
          });
        }
      }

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

      bucket.rows.push({
        optionKey,
        productId: row.productId,
        packageId: row.packageId || null,
        displayName: cleanTitle,
        category: categoryLabel,
        stock,
        inStock,
        stockLabel: formatPdfStock({ stock, inStock }),
        availabilityLabel: formatPdfStock({ stock, inStock }),
        buyPriceUsd,
        formattedBuyUsd: formatPdfUsd(buyPriceUsd),
        buyPriceEtb,
        formattedBuyEtb: formatPdfBuyEtb(buyPriceEtb),
        priceEtb: sellingPriceEtb,
        sellingPriceEtb,
        compareAtPriceEtb: resolved.compareAtPriceEtb,
        isOnSale: resolved.isOnSale,
        formattedPrice: formatPdfPrice(sellingPriceEtb, resolved.compareAtPriceEtb),
        profitEtb,
        formattedProfitEtb: formatPdfProfitEtb(profitEtb),
        marginPct,
        formattedMarginPct: formatPdfMarginPct(marginPct),
        isUnderpriced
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
        return a.sellingPriceEtb - b.sellingPriceEtb;
      })
    }));

  const totalRows = categoryGroups.reduce((sum, g) => sum + g.rowCount, 0);
  const avgProfitEtb =
    profitCount > 0 ? Math.round((profitSumEtb / profitCount) * 100) / 100 : null;

  return {
    generatedAt: report?.generatedAt || new Date().toISOString(),
    generatedLabel: formatPrettyDateTime(report?.generatedAt),
    exchangeRate: rateInfo.primaryRate,
    exchangeRateLabel: rateInfo.label,
    summary: {
      totalProducts: seenProductIds.size,
      totalRows,
      inStockRows,
      outOfStockRows,
      costedRows: profitCount,
      avgProfitEtb,
      formattedAvgProfitEtb: formatPdfProfitEtb(avgProfitEtb),
      underpricedCount: lowProfitItems.length,
      underpricedItems: lowProfitItems
    },
    groups: categoryGroups
  };
}

/**
 * Build the jsPDF document instance (used by downloadSourcePricesPdf and automated PDF export tests).
 */
export async function createProfitReportPdfDoc(report) {
  const [{ jsPDF }, autoTableMod] = await Promise.all([
    import("jspdf"),
    import("jspdf-autotable")
  ]);
  const autoTable = autoTableMod.default || autoTableMod.autoTable;

  const pdfData = buildPriceListPdfData(report);
  const { summary, groups, generatedAt, generatedLabel, exchangeRateLabel } = pdfData;

  const doc = new jsPDF({
    orientation: "landscape",
    unit: "mm",
    format: "a4",
    compress: true
  });

  const pageWidth = doc.internal.pageSize.getWidth(); // 297mm
  const pageHeight = doc.internal.pageSize.getHeight(); // 210mm
  const marginX = 14;
  const contentWidth = pageWidth - marginX * 2; // 269mm

  // Top flat accent bar (#FF4500)
  doc.setFillColor(255, 69, 0);
  doc.rect(0, 0, pageWidth, 2.2, "F");

  // Top internal warning pill right-aligned so sheet is never accidentally shared with buyers
  doc.setFillColor(254, 242, 242);
  doc.setDrawColor(220, 38, 38);
  doc.setLineWidth(0.35);
  const warnText = "Internal Profit Report - Not for Customers";
  doc.setFont("helvetica", "bold");
  doc.setFontSize(8);
  const warnWidth = doc.getTextWidth(warnText) + 7;
  doc.roundedRect(pageWidth - marginX - warnWidth, 6.5, warnWidth, 6.5, 1.2, 1.2, "FD");
  doc.setTextColor(185, 28, 28);
  doc.text(warnText, pageWidth - marginX - 3.5, 10.8, { align: "right" });

  // Store Name Header
  let cursorY = 11.5;
  doc.setFont("helvetica", "bold");
  doc.setFontSize(16);
  doc.setTextColor(15, 23, 42);
  doc.text("BirrDrop - Price & Profit Report", marginX, cursorY);

  // Timestamp + Active Exchange Rate right beneath header
  cursorY += 5.5;
  doc.setFont("helvetica", "normal");
  doc.setFontSize(8.5);
  doc.setTextColor(71, 85, 105);
  doc.text(
    sanitizePdfText(`Generated: ${generatedLabel}   |   ${exchangeRateLabel}`),
    marginX,
    cursorY
  );

  cursorY += 6;

  if (groups.length === 0) {
    doc.setFont("helvetica", "normal");
    doc.setFontSize(10);
    doc.setTextColor(100, 116, 139);
    doc.text("No live storefront products available for export.", marginX, cursorY + 4);
    cursorY += 12;
  } else {
    for (let gIdx = 0; gIdx < groups.length; gIdx++) {
      const group = groups[gIdx];
      if (cursorY > pageHeight - 40) {
        doc.addPage();
        cursorY = 16;
      }

      // Category Section Bar
      doc.setFillColor(241, 245, 249);
      doc.setDrawColor(203, 213, 225);
      doc.setLineWidth(0.3);
      doc.roundedRect(marginX, cursorY, contentWidth, 7.2, 1.2, 1.2, "FD");

      doc.setFont("helvetica", "bold");
      doc.setFontSize(9.2);
      doc.setTextColor(15, 23, 42);
      doc.text(group.category, marginX + 3.5, cursorY + 4.9);

      doc.setFont("helvetica", "normal");
      doc.setFontSize(7.8);
      doc.setTextColor(100, 116, 139);
      const groupMeta = `${group.productCount} ${
        group.productCount === 1 ? "product" : "products"
      } | ${group.rowCount} ${group.rowCount === 1 ? "item" : "items"}`;
      doc.text(groupMeta, marginX + contentWidth - 3.5, cursorY + 4.9, { align: "right" });

      cursorY += 9;

      const bodyRows = group.rows.map((row) => [
        row.displayName,
        row.stockLabel,
        row.formattedBuyUsd,
        row.formattedBuyEtb,
        row.formattedPrice,
        row.formattedProfitEtb,
        row.formattedMarginPct
      ]);

      autoTable(doc, {
        startY: cursorY,
        margin: { left: marginX, right: marginX, top: 14, bottom: 16 },
        showHead: "everyPage",
        rowPageBreak: "avoid",
        head: [
          [
            "Product",
            "Stock",
            "Buy Price (USD)",
            "Buy Price (ETB)",
            "Selling Price (ETB)",
            "Profit (ETB)",
            "Margin (%)"
          ]
        ],
        body: bodyRows,
        theme: "grid",
        styles: {
          font: "helvetica",
          fontSize: 8.2,
          cellPadding: { top: 2.3, right: 2.6, bottom: 2.3, left: 2.6 },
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
          fontSize: 7.5,
          halign: "left"
        },
        alternateRowStyles: {
          fillColor: [248, 250, 252]
        },
        columnStyles: {
          0: { cellWidth: 87, halign: "left" },
          1: { cellWidth: 28, halign: "right", font: "courier", fontStyle: "bold" },
          2: { cellWidth: 29, halign: "right", font: "courier" },
          3: { cellWidth: 31, halign: "right", font: "courier" },
          4: { cellWidth: 38, halign: "right", font: "courier", fontStyle: "bold" },
          5: { cellWidth: 32, halign: "right", font: "courier", fontStyle: "bold" },
          6: { cellWidth: 24, halign: "right", font: "courier", fontStyle: "bold" }
        },
        didParseCell: (hookData) => {
          if (hookData.section === "head" && hookData.column.index >= 1) {
            hookData.cell.styles.halign = "right";
          }
          if (hookData.section === "body") {
            const rawRow = group.rows[hookData.row.index];
            if (!rawRow) return;
            // Stock column coloring
            if (hookData.column.index === 1) {
              hookData.cell.styles.textColor = !rawRow.inStock
                ? [220, 38, 38]
                : rawRow.stock <= 3
                ? [180, 83, 9]
                : [21, 128, 61];
            }
            // Profit (ETB) & Margin (%) coloring — highlight <= 0 in red to spot underpriced items instantly
            if (
              (hookData.column.index === 5 || hookData.column.index === 6) &&
              rawRow.profitEtb !== null
            ) {
              if (rawRow.isUnderpriced) {
                hookData.cell.styles.textColor = [220, 38, 38];
                hookData.cell.styles.fillColor = [254, 242, 242];
              } else {
                hookData.cell.styles.textColor = [21, 128, 61];
              }
            }
          }
        }
      });

      cursorY = (doc.lastAutoTable?.finalY || cursorY) + 6;
    }
  }

  // Summary Footer Strip at Bottom of Report
  const summaryBoxHeight = summary.underpricedCount > 0 ? 22 : 16;
  if (cursorY > pageHeight - summaryBoxHeight - 16) {
    doc.addPage();
    cursorY = 16;
  }

  const boxGap = 3.5;
  const colW = (contentWidth - boxGap * 2) / 3;

  // Tile 1: Total Products Listed
  doc.setFillColor(248, 250, 252);
  doc.setDrawColor(203, 213, 225);
  doc.setLineWidth(0.3);
  doc.roundedRect(marginX, cursorY, colW, summaryBoxHeight, 1.5, 1.5, "FD");
  doc.setFont("helvetica", "bold");
  doc.setFontSize(7);
  doc.setTextColor(100, 116, 139);
  doc.text("TOTAL PRODUCTS LISTED", marginX + 3.5, cursorY + 5);
  doc.setFontSize(12);
  doc.setTextColor(15, 23, 42);
  doc.text(
    `${summary.totalProducts} products (${summary.totalRows} items)`,
    marginX + 3.5,
    cursorY + 12
  );

  // Tile 2: Average Profit per Item (ETB)
  const x2 = marginX + colW + boxGap;
  doc.setFillColor(248, 250, 252);
  doc.setDrawColor(203, 213, 225);
  doc.roundedRect(x2, cursorY, colW, summaryBoxHeight, 1.5, 1.5, "FD");
  doc.setFont("helvetica", "bold");
  doc.setFontSize(7);
  doc.setTextColor(100, 116, 139);
  doc.text("AVERAGE PROFIT PER ITEM (ETB)", x2 + 3.5, cursorY + 5);
  doc.setFontSize(12);
  if (summary.avgProfitEtb !== null && summary.avgProfitEtb <= 0) {
    doc.setTextColor(220, 38, 38);
  } else if (summary.avgProfitEtb !== null) {
    doc.setTextColor(21, 128, 61);
  } else {
    doc.setTextColor(100, 116, 139);
  }
  doc.text(summary.formattedAvgProfitEtb, x2 + 3.5, cursorY + 12);

  // Tile 3: Zero or Negative Profit Alert
  const x3 = marginX + (colW + boxGap) * 2;
  const hasUnderpriced = summary.underpricedCount > 0;
  doc.setFillColor(hasUnderpriced ? 254 : 240, hasUnderpriced ? 242 : 253, hasUnderpriced ? 242 : 244);
  doc.setDrawColor(hasUnderpriced ? 220 : 22, hasUnderpriced ? 38 : 163, hasUnderpriced ? 38 : 74);
  doc.roundedRect(x3, cursorY, colW, summaryBoxHeight, 1.5, 1.5, "FD");
  doc.setFont("helvetica", "bold");
  doc.setFontSize(7);
  doc.setTextColor(hasUnderpriced ? 185 : 21, hasUnderpriced ? 28 : 128, hasUnderpriced ? 28 : 61);
  doc.text("ZERO / NEGATIVE PROFIT ITEMS", x3 + 3.5, cursorY + 5);
  doc.setFontSize(11);
  doc.text(
    hasUnderpriced
      ? `${summary.underpricedCount} flagged (review pricing)`
      : "0 flagged (all profitable)",
    x3 + 3.5,
    cursorY + 11.5
  );
  if (hasUnderpriced) {
    doc.setFont("helvetica", "normal");
    doc.setFontSize(7);
    const names = summary.underpricedItems
      .slice(0, 3)
      .map((i) => `${i.displayName} (${formatPdfProfitEtb(i.profitEtb)})`)
      .join(", ");
    const suffix = summary.underpricedCount > 3 ? ` +${summary.underpricedCount - 3} more` : "";
    doc.text(sanitizePdfText(`${names}${suffix}`).slice(0, 72), x3 + 3.5, cursorY + 17.5);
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
      `BirrDrop | Internal Profit Report - Not for Customers | ${exchangeRateLabel} | Generated: ${generatedLabel}`,
      marginX,
      pageHeight - 6
    );
    doc.text(`Page ${p} of ${totalPages}`, pageWidth - marginX, pageHeight - 6, {
      align: "right"
    });
  }

  const dateStamp = formatDateStamp(generatedAt);
  const filename = `birrdrop-profit-report-${dateStamp}.pdf`;
  return { doc, filename, pdfData };
}

/**
 * Cross-browser PDF saver that works reliably on desktop Chrome/Firefox/Edge
 * AND mobile Chrome/Safari browsers.
 */
export function savePdfCrossBrowser(doc, filename) {
  try {
    const blob = doc.output("blob");
    if (blob && typeof URL !== "undefined" && typeof URL.createObjectURL === "function") {
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = filename;
      link.rel = "noopener";
      link.style.display = "none";
      document.body.appendChild(link);
      link.click();
      window.setTimeout(() => {
        try {
          document.body.removeChild(link);
          URL.revokeObjectURL(url);
        } catch {
          // Ignore cleanup errors
        }
      }, 2500);
      return;
    }
  } catch {
    // Fall back to jsPDF native save
  }
  doc.save(filename);
}

/**
 * Generate and download the BirrDrop Internal Profit & Price Report PDF.
 */
export async function downloadSourcePricesPdf(report) {
  const { doc, filename, pdfData } = await createProfitReportPdfDoc(report);
  savePdfCrossBrowser(doc, filename);
  return {
    filename,
    totalProducts: pdfData.summary.totalProducts,
    totalRows: pdfData.summary.totalRows
  };
}
