function formatUsd(val) {
  if (val === null || val === undefined || !Number.isFinite(Number(val))) return "—";
  const n = Number(val);
  if (n > 0 && n < 1) return `$${n.toFixed(4).replace(/0+$/, "").replace(/\.$/, "")}`;
  return `$${n.toFixed(2)}`;
}

function formatEtb(val) {
  if (val === null || val === undefined || !Number.isFinite(Number(val))) return "—";
  return `${Math.round(Number(val)).toLocaleString("en-US")} ETB`;
}

function formatMargin(marginEtb, marginPct) {
  if (marginEtb === null || marginEtb === undefined) return "—";
  const sign = marginEtb >= 0 ? "+" : "";
  const etbPart = `${sign}${Math.round(marginEtb).toLocaleString("en-US")} ETB`;
  if (marginPct === null || marginPct === undefined) return etbPart;
  const pctSign = marginPct >= 0 ? "+" : "";
  return `${etbPart} (${pctSign}${Number(marginPct).toFixed(1)}%)`;
}

function formatStatusAndStock(row) {
  const visLabel = row.visible === false ? "Hidden" : "Live";
  const n = Math.max(0, Math.floor(Number(row.stock) || 0));
  const stockLabel = n === 0 ? "Out of Stock" : `In Stock (${n.toLocaleString("en-US")})`;
  return `${visLabel} · ${stockLabel}`;
}

function formatMarkupLabel(cfg) {
  if (!cfg) return "0%";
  const val = Number(cfg.value ?? 0);
  if (cfg.mode === "flat") return `+${val} ETB`;
  return `${val}%`;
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
    return d.toLocaleString("en-US", {
      year: "numeric",
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit"
    });
  } catch {
    return d.toISOString();
  }
}

const FILTER_LABELS = {
  all: "All Suppliers",
  cheaptools: "CheapTools Only",
  fazercards: "FazerCards Only",
  manual: "Manual / Gemini Only"
};

/**
 * Generate and download a crisp, light-mode print-ready PDF of BirrDrop's
 * imported catalog and wholesale source prices.
 * Lazy-loads jsPDF + jspdf-autotable so the main storefront bundle stays light.
 */
export async function downloadSourcePricesPdf(report) {
  const [{ jsPDF }, autoTableMod] = await Promise.all([
    import("jspdf"),
    import("jspdf-autotable")
  ]);
  const autoTable = autoTableMod.default || autoTableMod.autoTable;

  const doc = new jsPDF({
    orientation: "landscape",
    unit: "mm",
    format: "a4",
    compress: true
  });

  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const marginX = 14;
  const contentWidth = pageWidth - marginX * 2; // 269mm on A4 landscape

  const summary = report?.summary || {};
  const groups = Array.isArray(report?.groups) ? report.groups : [];
  const supplierFilter = report?.supplierFilter || "all";
  const visibilityFilter = report?.visibilityFilter === "live" ? "live" : "all";
  const generatedAt = report?.generatedAt || new Date().toISOString();
  const filterLabel = FILTER_LABELS[supplierFilter] || "All Suppliers";
  const visFilterLabel = visibilityFilter === "live" ? "Live Products Only" : "All Products";

  // Top flat accent bar
  doc.setFillColor(255, 77, 46); // #ff4d2e
  doc.rect(0, 0, pageWidth, 2.2, "F");

  // Header Title
  let cursorY = 13;
  doc.setFont("helvetica", "bold");
  doc.setFontSize(16);
  doc.setTextColor(15, 23, 42); // #0f172a
  doc.text("BirrDrop — Product & Price List", marginX, cursorY);

  // Meta subtitle line
  cursorY += 5.5;
  doc.setFont("helvetica", "normal");
  doc.setFontSize(8.5);
  doc.setTextColor(100, 116, 139); // #64748b
  const ctRate = summary.exchangeRates?.cheaptools ?? 200;
  const fcRate = summary.exchangeRates?.fazercards ?? 200;
  const rateText =
    ctRate === fcRate
      ? `Rate: ${ctRate} ETB/USD`
      : `Rates: CT ${ctRate} · FC ${fcRate} ETB/USD`;
  const ctMarkup = formatMarkupLabel(summary.markups?.cheaptools);
  const fcMarkup = formatMarkupLabel(summary.markups?.fazercards);
  const markupText =
    ctMarkup === fcMarkup
      ? `Markup: ${ctMarkup}`
      : `Markup: CT ${ctMarkup} · FC ${fcMarkup}`;
  doc.text(
    `Exported: ${formatPrettyDateTime(generatedAt)}   |   ${visFilterLabel} · ${filterLabel}   |   ${rateText}   |   ${markupText}`,
    marginX,
    cursorY
  );

  // 4-tile summary KPI strip (flat light-mode bordered boxes)
  cursorY += 5;
  const boxGap = 3.5;
  const boxWidth = (contentWidth - boxGap * 3) / 4;
  const boxHeight = 15;
  const stats = [
    { label: "LIVE PRODUCTS", value: String(summary.liveProducts ?? summary.totalProducts ?? 0) },
    { label: "IN STOCK", value: String(summary.activeProducts ?? 0), color: [22, 163, 74] },
    { label: "OUT OF STOCK", value: String(summary.outOfStockProducts ?? 0), color: [220, 38, 38] },
    { label: "VARIANTS / PACKAGES", value: String(summary.totalRows ?? 0) }
  ];

  stats.forEach((stat, idx) => {
    const x = marginX + idx * (boxWidth + boxGap);
    doc.setFillColor(248, 250, 252);
    doc.setDrawColor(226, 232, 240);
    doc.setLineWidth(0.3);
    doc.roundedRect(x, cursorY, boxWidth, boxHeight, 1.5, 1.5, "FD");

    doc.setFont("helvetica", "bold");
    doc.setFontSize(6.8);
    doc.setTextColor(100, 116, 139);
    doc.text(stat.label, x + 3.5, cursorY + 5);

    doc.setFont("helvetica", "bold");
    doc.setFontSize(12);
    const [r, g, b] = stat.color || [15, 23, 42];
    doc.setTextColor(r, g, b);
    doc.text(stat.value, x + 3.5, cursorY + 11.8);
  });

  cursorY += boxHeight + 7;

  if (groups.length === 0) {
    doc.setFont("helvetica", "normal");
    doc.setFontSize(10);
    doc.setTextColor(100, 116, 139);
    doc.text("No imported products match the selected supplier filter.", marginX, cursorY + 4);
  } else {
    for (let gIdx = 0; gIdx < groups.length; gIdx++) {
      const group = groups[gIdx];
      // Start a new page if not enough space for group heading + table header + 1 row
      if (cursorY > pageHeight - 36) {
        doc.addPage();
        cursorY = 16;
      }

      // Group Section Bar
      doc.setFillColor(241, 245, 249);
      doc.setDrawColor(203, 213, 225);
      doc.setLineWidth(0.3);
      doc.roundedRect(marginX, cursorY, contentWidth, 7.5, 1.2, 1.2, "FD");

      doc.setFont("helvetica", "bold");
      doc.setFontSize(9.5);
      doc.setTextColor(15, 23, 42);
      doc.text(group.label, marginX + 3.5, cursorY + 5.1);

      doc.setFont("helvetica", "normal");
      doc.setFontSize(8);
      doc.setTextColor(100, 116, 139);
      const groupMeta = `${group.productCount} ${group.productCount === 1 ? "product" : "products"} · ${
        group.rowCount
      } ${group.rowCount === 1 ? "row" : "rows"}`;
      doc.text(groupMeta, marginX + contentWidth - 3.5, cursorY + 5.1, { align: "right" });

      cursorY += 9.5;

      const bodyRows = group.rows.map((row) => [
        row.displayName || row.productName,
        row.category || "—",
        row.supplierLabel,
        formatUsd(row.wholesaleUsd),
        formatEtb(row.retailEtb),
        formatMargin(row.marginEtb, row.marginPct),
        formatStatusAndStock(row)
      ]);

      autoTable(doc, {
        startY: cursorY,
        margin: { left: marginX, right: marginX, top: 14, bottom: 14 },
        showHead: "everyPage",
        rowPageBreak: "avoid",
        head: [
          [
            "Product & Variant / Package",
            "Category",
            "Supplier",
            "Cost (USD)",
            "Selling (ETB)",
            "Est. Margin (ETB)",
            "Status / Stock"
          ]
        ],
        body: bodyRows,
        theme: "grid",
        styles: {
          font: "helvetica",
          fontSize: 8.0,
          cellPadding: { top: 2.3, right: 2.6, bottom: 2.3, left: 2.6 },
          textColor: [15, 23, 42],
          lineColor: [226, 232, 240],
          lineWidth: 0.2,
          overflow: "linebreak",
          valign: "middle"
        },
        headStyles: {
          fillColor: [24, 24, 27], // #18181b
          textColor: [255, 255, 255],
          fontStyle: "bold",
          fontSize: 7.4,
          halign: "left"
        },
        alternateRowStyles: {
          fillColor: [248, 250, 252]
        },
        columnStyles: {
          0: { cellWidth: 82, halign: "left" },
          1: { cellWidth: 32, halign: "left", textColor: [71, 85, 105] },
          2: { cellWidth: 25, halign: "left", textColor: [71, 85, 105] },
          3: { cellWidth: 25, halign: "right", font: "courier", fontStyle: "bold" },
          4: { cellWidth: 28, halign: "right", font: "courier", fontStyle: "bold" },
          5: { cellWidth: 41, halign: "right", font: "courier" },
          6: { cellWidth: 36, halign: "right", font: "courier", fontStyle: "bold" }
        },
        didParseCell: (hookData) => {
          if (hookData.section === "head" && hookData.column.index >= 3) {
            hookData.cell.styles.halign = "right";
          }
          if (hookData.section === "body") {
            const rawRow = group.rows[hookData.row.index];
            if (!rawRow) return;
            // Margin column color coding
            if (hookData.column.index === 5 && rawRow.marginEtb !== null) {
              hookData.cell.styles.textColor =
                rawRow.marginEtb < 0 ? [220, 38, 38] : [21, 128, 61];
            }
            // Status / Stock column color coding
            if (hookData.column.index === 6) {
              hookData.cell.styles.textColor =
                rawRow.visible === false
                  ? [100, 116, 139]
                  : rawRow.stock <= 0
                  ? [220, 38, 38]
                  : rawRow.stock <= 5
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
      "BirrDrop Admin · Internal Catalog & Wholesale Source Prices (Confidential)",
      marginX,
      pageHeight - 6
    );
    doc.text(`Page ${p} of ${totalPages}`, pageWidth - marginX, pageHeight - 6, {
      align: "right"
    });
  }

  const dateStamp = formatDateStamp(generatedAt);
  const visSuffix = visibilityFilter === "live" ? "-live" : "";
  const supSuffix = supplierFilter === "all" ? "" : `-${supplierFilter}`;
  const filename = `birrdrop-price-list${visSuffix}${supSuffix}-${dateStamp}.pdf`;
  doc.save(filename);
  return { filename, totalProducts: summary.totalProducts ?? 0, totalRows: summary.totalRows ?? 0 };
}
