import {
  formatPdfMarginPct,
  formatPdfProfitEtb,
  formatPdfUsd,
  sanitizePdfText,
  savePdfCrossBrowser
} from "./exportSourcePricesPdf.js";

function dateStampNow() {
  const d = new Date();
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd}`;
}

function prettyNow() {
  const d = new Date();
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

function formatShortDateTime(iso) {
  if (!iso) return "-";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "-";
  try {
    return sanitizePdfText(
      d.toLocaleString("en-US", {
        month: "short",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit"
      })
    );
  } catch {
    return sanitizePdfText(d.toISOString().slice(0, 16));
  }
}

function fmtEtb(amount) {
  const n = Number(amount);
  if (!Number.isFinite(n)) return "-";
  return `${Math.round(n).toLocaleString("en-US")} ETB`;
}

async function loadPdfLibs() {
  const [{ jsPDF }, autoTableMod] = await Promise.all([
    import("jspdf"),
    import("jspdf-autotable")
  ]);
  const autoTable = autoTableMod.default || autoTableMod.autoTable;
  return { jsPDF, autoTable };
}

function renderReportHeader(doc, { title, subtitle, generatedLabel }) {
  const pageWidth = doc.internal.pageSize.getWidth();
  const marginX = 12;

  doc.setFillColor(18, 18, 20);
  doc.rect(0, 0, pageWidth, 24, "F");
  doc.setFillColor(240, 82, 50);
  doc.rect(0, 23.2, pageWidth, 0.8, "F");

  doc.setFont("helvetica", "bold");
  doc.setFontSize(14);
  doc.setTextColor(255, 255, 255);
  doc.text(`BirrDrop - ${sanitizePdfText(title)}`, marginX, 11.5);

  doc.setFont("helvetica", "normal");
  doc.setFontSize(8.5);
  doc.setTextColor(203, 213, 225);
  doc.text(sanitizePdfText(subtitle), marginX, 18.2);
  doc.text(`Generated: ${generatedLabel}`, pageWidth - marginX, 18.2, { align: "right" });
}

function renderSummaryTiles(doc, tiles, startY) {
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const marginX = 12;
  const usableWidth = pageWidth - marginX * 2;
  const tileH = 17;
  const gap = 3.5;

  let y = startY + 6;
  if (y + tileH + 14 > pageHeight) {
    doc.addPage();
    y = 16;
  }

  const colW = (usableWidth - gap * (tiles.length - 1)) / tiles.length;
  tiles.forEach((tile, i) => {
    const x = marginX + i * (colW + gap);
    doc.setFillColor(248, 250, 252);
    doc.setDrawColor(203, 213, 225);
    doc.roundedRect(x, y, colW, tileH, 1.5, 1.5, "FD");

    doc.setFont("helvetica", "bold");
    doc.setFontSize(7);
    doc.setTextColor(100, 116, 139);
    doc.text(sanitizePdfText(tile.label).toUpperCase(), x + 3, y + 5.2);

    doc.setFontSize(11);
    if (tile.tone === "good") doc.setTextColor(21, 128, 61);
    else if (tile.tone === "bad") doc.setTextColor(220, 38, 38);
    else doc.setTextColor(15, 23, 42);
    doc.text(sanitizePdfText(tile.value), x + 3, y + 12.2);
  });
}

function renderPageFooters(doc, footerLeft) {
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const marginX = 12;
  const totalPages = doc.getNumberOfPages();
  for (let p = 1; p <= totalPages; p++) {
    doc.setPage(p);
    doc.setDrawColor(226, 232, 240);
    doc.setLineWidth(0.25);
    doc.line(marginX, pageHeight - 10, pageWidth - marginX, pageHeight - 10);
    doc.setFont("helvetica", "normal");
    doc.setFontSize(7.5);
    doc.setTextColor(100, 116, 139);
    doc.text(sanitizePdfText(footerLeft), marginX, pageHeight - 6);
    doc.text(`Page ${p} of ${totalPages}`, pageWidth - marginX, pageHeight - 6, { align: "right" });
  }
}

/**
 * Export currently filtered Orders to a clean Landscape PDF with per-item Cost,
 * Profit, Profit Margin %, and summary totals footer.
 */
export async function downloadOrdersReportPdf({
  orders = [],
  filterLabel = "All",
  exchangeRates = { cheaptools: 200, fazercards: 200, bulkepin: 200 }
} = {}) {
  const { jsPDF, autoTable } = await loadPdfLibs();
  const doc = new jsPDF({ orientation: "landscape", unit: "mm", format: "a4" });
  const generatedLabel = prettyNow();
  const defaultRate =
    Number(exchangeRates?.bulkepin || exchangeRates?.cheaptools || exchangeRates?.fazercards || 200) ||
    200;

  renderReportHeader(doc, {
    title: "Orders & Profit Report",
    subtitle: `Filter: ${filterLabel} | ${orders.length} order(s) | Rate ref: 1 USD = ${defaultRate} ETB`,
    generatedLabel
  });

  let totalRevenueEtb = 0;
  let totalCostEtb = 0;
  let totalProfitEtb = 0;
  let costedCount = 0;

  const rows = orders.map((o) => {
    const isRefunded = String(o.status || "").toLowerCase() === "refunded";
    const saleEtb = Number(o.priceEtb || 0);
    const isCt = o.fulfillmentType === "auto_cheaptools" || Boolean(o.cheaptools?.orderId);
    const rate = isCt
      ? Number(exchangeRates?.cheaptools || defaultRate)
      : Number(exchangeRates?.bulkepin || exchangeRates?.fazercards || defaultRate);

    const rawUsd = Number(
      o.wholesaleUsd ??
        o.cheaptools?.costUsd ??
        o.bulkepin?.costUsd ??
        o.fazercards?.costUsd ??
        0
    );
    const hasUsd = Number.isFinite(rawUsd) && rawUsd > 0;
    const rawCostEtb = Number(o.costEtb ?? 0);
    const costEtb = hasUsd
      ? Math.round(rawUsd * rate * 100) / 100
      : Number.isFinite(rawCostEtb) && rawCostEtb > 0
      ? rawCostEtb
      : null;

    let profitEtb = null;
    let marginPct = null;
    if (!isRefunded) {
      totalRevenueEtb += saleEtb;
      if (costEtb !== null) {
        profitEtb = Math.round((saleEtb - costEtb) * 100) / 100;
        marginPct = saleEtb > 0 ? Number(((profitEtb / saleEtb) * 100).toFixed(1)) : null;
        totalCostEtb += costEtb;
        totalProfitEtb += profitEtb;
        costedCount++;
      }
    }

    const buyerLabel = sanitizePdfText(
      [o.buyerName, o.buyerUsername ? `@${o.buyerUsername}` : "", o.telegramId ? `(${o.telegramId})` : ""]
        .filter(Boolean)
        .join(" "),
      String(o.telegramId || "-")
    );
    const productLabel = sanitizePdfText(
      o.packageLabel && o.packageLabel !== o.productName
        ? `${o.productName} - ${o.packageLabel}`
        : o.productName || o.productId
    );
    const costDisplay = isRefunded
      ? "-"
      : costEtb !== null
      ? hasUsd
        ? `${fmtEtb(costEtb)} (${formatPdfUsd(rawUsd)})`
        : fmtEtb(costEtb)
      : "-";

    return [
      formatShortDateTime(o.createdAt),
      sanitizePdfText(o.id),
      buyerLabel,
      productLabel,
      sanitizePdfText(o.status),
      isRefunded ? `${fmtEtb(saleEtb)} (Ref)` : fmtEtb(saleEtb),
      costDisplay,
      isRefunded ? "0 ETB" : formatPdfProfitEtb(profitEtb),
      isRefunded ? "-" : formatPdfMarginPct(marginPct)
    ];
  });

  autoTable(doc, {
    startY: 29,
    margin: { left: 12, right: 12, bottom: 16 },
    head: [["Date", "Order ID", "Buyer", "Product / Package", "Status", "Sale (ETB)", "Cost", "Profit", "Margin"]],
    body: rows.length > 0 ? rows : [["-", "-", "No orders in this filter", "-", "-", "-", "-", "-", "-"]],
    theme: "grid",
    styles: { fontSize: 7.5, cellPadding: 2.2, textColor: [15, 23, 42], lineColor: [226, 232, 240] },
    headStyles: { fillColor: [24, 24, 27], textColor: [255, 255, 255], fontStyle: "bold" },
    alternateRowStyles: { fillColor: [248, 250, 252] },
    columnStyles: {
      5: { halign: "right" },
      6: { halign: "right" },
      7: { halign: "right", fontStyle: "bold" },
      8: { halign: "right" }
    }
  });

  const overallMargin =
    totalRevenueEtb > 0 && costedCount > 0
      ? ` (${((totalProfitEtb / totalRevenueEtb) * 100).toFixed(1)}%)`
      : "";

  renderSummaryTiles(
    doc,
    [
      { label: "Total Orders", value: `${orders.length.toLocaleString("en-US")}` },
      { label: "Total Revenue (Non-Refunded)", value: fmtEtb(totalRevenueEtb) },
      { label: "Total Cost (ETB)", value: costedCount > 0 ? fmtEtb(totalCostEtb) : "-" },
      {
        label: "Total Profit",
        value: costedCount > 0 ? `${formatPdfProfitEtb(totalProfitEtb)}${overallMargin}` : "-",
        tone: totalProfitEtb > 0 ? "good" : totalProfitEtb < 0 ? "bad" : "neutral"
      }
    ],
    doc.lastAutoTable?.finalY || 40
  );

  renderPageFooters(doc, `BirrDrop Admin | Orders Report (${filterLabel}) | Generated: ${generatedLabel}`);
  const filename = `birrdrop-orders-${dateStampNow()}.pdf`;
  savePdfCrossBrowser(doc, filename);
  return { filename, count: orders.length };
}

/**
 * Export currently filtered Deposits to a clean Portrait/Landscape PDF.
 */
export async function downloadDepositsReportPdf({ deposits = [], filterLabel = "All" } = {}) {
  const { jsPDF, autoTable } = await loadPdfLibs();
  const doc = new jsPDF({ orientation: "portrait", unit: "mm", format: "a4" });
  const generatedLabel = prettyNow();

  renderReportHeader(doc, {
    title: "Deposits Report",
    subtitle: `Filter: ${filterLabel} | ${deposits.length} deposit(s)`,
    generatedLabel
  });

  let totalAmount = 0;
  let approvedAmount = 0;
  let pendingAmount = 0;

  const rows = deposits.map((d) => {
    const amt = Number(d.amount || 0);
    totalAmount += amt;
    if (d.status === "approved") approvedAmount += amt;
    else if (d.status === "pending" || d.status === "pending_review") pendingAmount += amt;

    const buyer = sanitizePdfText(
      [d.buyerName || d.userLabel, d.buyerUsername ? `@${d.buyerUsername}` : "", d.telegramId ? `(${d.telegramId})` : ""]
        .filter(Boolean)
        .join(" "),
      String(d.telegramId || "-")
    );
    const statusText =
      d.status === "approved" && d.autoApproved
        ? "Approved (Auto)"
        : d.status === "pending_review"
        ? "Pending Review"
        : sanitizePdfText(d.status);

    return [
      formatShortDateTime(d.createdAt),
      buyer,
      sanitizePdfText(d.method || "Telebirr"),
      sanitizePdfText(d.referenceId || "-"),
      fmtEtb(amt),
      statusText
    ];
  });

  autoTable(doc, {
    startY: 29,
    margin: { left: 12, right: 12, bottom: 16 },
    head: [["Date", "Buyer", "Method", "Reference", "Amount (ETB)", "Status"]],
    body: rows.length > 0 ? rows : [["-", "No deposits in this filter", "-", "-", "-", "-"]],
    theme: "grid",
    styles: { fontSize: 8, cellPadding: 2.4, textColor: [15, 23, 42], lineColor: [226, 232, 240] },
    headStyles: { fillColor: [24, 24, 27], textColor: [255, 255, 255], fontStyle: "bold" },
    alternateRowStyles: { fillColor: [248, 250, 252] },
    columnStyles: {
      4: { halign: "right", fontStyle: "bold" }
    }
  });

  renderSummaryTiles(
    doc,
    [
      { label: "Total Deposits", value: `${deposits.length.toLocaleString("en-US")}` },
      { label: "Filtered Sum", value: fmtEtb(totalAmount) },
      { label: "Approved Total", value: fmtEtb(approvedAmount), tone: "good" },
      { label: "Pending Total", value: fmtEtb(pendingAmount) }
    ],
    doc.lastAutoTable?.finalY || 40
  );

  renderPageFooters(doc, `BirrDrop Admin | Deposits Report (${filterLabel}) | Generated: ${generatedLabel}`);
  const filename = `birrdrop-deposits-${dateStampNow()}.pdf`;
  savePdfCrossBrowser(doc, filename);
  return { filename, count: deposits.length };
}

/**
 * Export currently filtered Buyers list to a clean PDF.
 */
export async function downloadBuyersReportPdf({ buyers = [], filterLabel = "All" } = {}) {
  const { jsPDF, autoTable } = await loadPdfLibs();
  const doc = new jsPDF({ orientation: "portrait", unit: "mm", format: "a4" });
  const generatedLabel = prettyNow();

  renderReportHeader(doc, {
    title: "Buyers Report",
    subtitle: `Filter: ${filterLabel} | ${buyers.length} buyer(s)`,
    generatedLabel
  });

  let totalBalance = 0;
  let totalSpent = 0;
  let totalOrders = 0;

  const rows = buyers.map((u) => {
    const bal = Number(u.walletBalance || 0);
    const spent = Number(u.totalSpent || 0);
    const ordCount = Number(u.ordersCount || 0);
    totalBalance += bal;
    totalSpent += spent;
    totalOrders += ordCount;

    const handle = u.username ? `@${String(u.username).replace(/^@/, "")}` : "";
    const nameStr = sanitizePdfText(
      [u.displayName || [u.firstName, u.lastName].filter(Boolean).join(" "), handle]
        .filter(Boolean)
        .join(" / "),
      "Buyer"
    );

    return [
      nameStr,
      sanitizePdfText(u.telegramId || "-"),
      fmtEtb(bal),
      fmtEtb(spent),
      ordCount.toLocaleString("en-US"),
      u.isBlocked ? "Blocked" : "Active"
    ];
  });

  autoTable(doc, {
    startY: 29,
    margin: { left: 12, right: 12, bottom: 16 },
    head: [["Buyer Name / Handle", "Telegram ID", "Wallet Balance", "Total Spent", "Orders", "Status"]],
    body: rows.length > 0 ? rows : [["No buyers in this filter", "-", "-", "-", "-", "-"]],
    theme: "grid",
    styles: { fontSize: 8, cellPadding: 2.4, textColor: [15, 23, 42], lineColor: [226, 232, 240] },
    headStyles: { fillColor: [24, 24, 27], textColor: [255, 255, 255], fontStyle: "bold" },
    alternateRowStyles: { fillColor: [248, 250, 252] },
    columnStyles: {
      2: { halign: "right", fontStyle: "bold" },
      3: { halign: "right" },
      4: { halign: "right" }
    }
  });

  renderSummaryTiles(
    doc,
    [
      { label: "Total Buyers", value: `${buyers.length.toLocaleString("en-US")}` },
      { label: "Total Orders", value: `${totalOrders.toLocaleString("en-US")}` },
      { label: "Total Spent", value: fmtEtb(totalSpent), tone: "good" },
      { label: "Wallet Liability", value: fmtEtb(totalBalance) }
    ],
    doc.lastAutoTable?.finalY || 40
  );

  renderPageFooters(doc, `BirrDrop Admin | Buyers Report (${filterLabel}) | Generated: ${generatedLabel}`);
  const filename = `birrdrop-buyers-${dateStampNow()}.pdf`;
  savePdfCrossBrowser(doc, filename);
  return { filename, count: buyers.length };
}
