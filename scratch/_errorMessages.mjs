const CONNECTION_MESSAGE = "Gagal terhubung ke backend. Pastikan backend sudah menyala.";
const UNKNOWN_MESSAGE = "Proses gagal. Coba lagi. Jika terus berulang, hubungi admin.";
function toItems(raw) {
  if (!Array.isArray(raw)) return [];
  return raw.slice(0, 50).map((row) => ({
    order_id: String(row?.order_id ?? ""),
    sku: String(row?.sku ?? ""),
    excel_qty: Number(row?.excel_qty ?? 0),
    pdf_qty: row?.pdf_qty === null || row?.pdf_qty === void 0 ? null : Number(row.pdf_qty),
    status: row?.status,
    reason: row?.reason,
    page_index: row?.page_index ?? null
  }));
}
function describeProcessFailure(err) {
  if (!err?.response) {
    return { message: CONNECTION_MESSAGE };
  }
  const detail = err.response.data?.detail;
  if (detail && typeof detail === "object" && detail.code === "QTY_MISMATCH") {
    const items = toItems(detail.mismatches);
    const total = typeof detail.total === "number" && detail.total > 0 ? detail.total : items.length;
    return {
      message: `Qty di Excel tidak cocok dengan qty di label asli pada ${total} item. Perbaiki Excel lalu unggah ulang.`,
      qtyMismatch: { items, total }
    };
  }
  if (typeof detail === "string" && detail.trim()) {
    return { message: detail.trim() };
  }
  const objectMessage = detail && typeof detail === "object" ? detail.message : void 0;
  if (typeof objectMessage === "string" && objectMessage.trim()) {
    return { message: objectMessage.trim() };
  }
  const statusText = err.response.statusText;
  if (typeof statusText === "string" && statusText.trim()) {
    return { message: statusText.trim() };
  }
  return { message: UNKNOWN_MESSAGE };
}
export {
  describeProcessFailure
};
