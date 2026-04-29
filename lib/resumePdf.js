/**
 * Build a simple, readable PDF from the app's plain-text resume format
 * (name/contact lines, ## sections, - bullets).
 */
const PDFDocument = require("pdfkit");

const PAGE_WIDTH = 612;
const MARGIN = 50;
const CONTENT_WIDTH = PAGE_WIDTH - MARGIN * 2;

function renderPlainTextResume(doc, rawText) {
  const text = String(rawText || "").trim();
  if (!text) {
    doc.font("Helvetica").fontSize(11).fillColor("#333333").text("No resume content yet. Add text on the Resume page and click Save, then download again.", {
      width: CONTENT_WIDTH,
    });
    return;
  }

  const lines = text.split(/\r?\n/);
  let i = 0;

  /** Lines before first ## section: name + contact */
  const headerLines = [];
  while (i < lines.length) {
    const line = lines[i].trim();
    i += 1;
    if (!line) {
      if (headerLines.length) break;
      continue;
    }
    if (line.startsWith("##")) {
      i -= 1;
      break;
    }
    headerLines.push(line);
  }

  if (headerLines.length) {
    doc.font("Helvetica-Bold").fontSize(18).fillColor("#111111").text(headerLines[0], { width: CONTENT_WIDTH });
    doc.moveDown(0.35);
    doc.font("Helvetica").fontSize(10).fillColor("#333333");
    for (let h = 1; h < headerLines.length; h += 1) {
      doc.text(headerLines[h], { width: CONTENT_WIDTH });
      doc.moveDown(0.15);
    }
    doc.moveDown(0.6);
  }

  doc.font("Helvetica").fontSize(10).fillColor("#333333");

  while (i < lines.length) {
    const raw = lines[i];
    i += 1;
    const line = raw.trim();
    if (!line) {
      doc.moveDown(0.25);
      continue;
    }

    if (line.startsWith("##")) {
      const title = line.replace(/^#+\s*/, "").trim();
      doc.moveDown(0.45);
      doc.font("Helvetica-Bold").fontSize(12).fillColor("#111111").text(title, { width: CONTENT_WIDTH });
      doc.moveDown(0.35);
      doc.font("Helvetica").fontSize(10).fillColor("#333333");
      continue;
    }

    if (line.startsWith("-")) {
      const bullet = line.replace(/^-\s*/, "").trim();
      doc.text("• " + bullet, { width: CONTENT_WIDTH - 18, indent: 14, continued: false });
      doc.moveDown(0.12);
      continue;
    }

    doc.text(line, { width: CONTENT_WIDTH });
    doc.moveDown(0.18);
  }
}

/** Stream a resume PDF to an HTTP response. */
function pipeResumePdf(res, rawText) {
  res.setHeader("Content-Type", "application/pdf");
  res.setHeader("Content-Disposition", 'attachment; filename="resume.pdf"');

  const doc = new PDFDocument({
    margin: MARGIN,
    size: "LETTER",
    info: { Title: "Resume", Author: "Resume workspace" },
  });

  doc.pipe(res);
  renderPlainTextResume(doc, rawText);
  doc.end();
}

module.exports = { pipeResumePdf, renderPlainTextResume };
