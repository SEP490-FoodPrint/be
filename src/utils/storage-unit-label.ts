/**
 * Chuẩn hóa tên tủ lưu mẫu trong thông báo để không bị lặp chữ "Tủ Tủ ...".
 */
export function formatStorageUnitLabel(
  name: string | null | undefined,
  prefixLower = false,
): string {
  const trimmed = String(name ?? "").trim();
  if (!trimmed) return prefixLower ? "tủ lưu mẫu" : "Tủ lưu mẫu";
  if (/^tủ(?:\s|$)/i.test(trimmed)) {
    return prefixLower ? `t${trimmed.slice(1)}` : trimmed;
  }
  return `${prefixLower ? "tủ" : "Tủ"} ${trimmed}`;
}
