/** Tiền tố khoá Redis của mọi hàng đợi BullMQ trong FoodPrint (email, blockchain). */
export const QUEUE_PREFIX = "foodprint:queue";

/**
 * Chu kỳ worker kiểm tra job bị bỏ dở (mặc định BullMQ 30 giây). Job bỏ dở được trả về hàng chờ sau hai lượt
 * (lượt đầu chạy ngay khi worker khởi động), nên khởi động lại BE thì hàng đợi chạy lại sau khoảng 5 giây thay vì
 * gần 1 phút. Lượt kiểm tra chỉ xem job còn khoá hay không nên không ảnh hưởng job đang chạy (khoá vẫn gia hạn).
 */
export const QUEUE_STALLED_INTERVAL_MS = 5_000;

type ScanClient = {
  scanIterator(options: {
    MATCH: string;
    COUNT?: number;
  }): AsyncIterable<string | string[]>;
  del(keys: string[]): Promise<number>;
};

/**
 * Xoá khoá "đang kiểm tra job mồ côi" (`<prefix>:<queue>:stalled-check`) của mọi hàng đợi khi khởi động.
 *
 * BullMQ đặt khoá này với hạn bằng chu kỳ kiểm tra (vài chục giây). Redis lưu hạn theo giờ tuyệt đối, nên khi giờ
 * máy bị chỉnh lùi (test ngày tương lai rồi chỉnh về), khoá có thể sống thêm nhiều ngày. Trong lúc đó BullMQ không
 * trả job bị bỏ dở về hàng chờ và cả hàng đợi đứng im. Xoá khoá chỉ cho lượt kiểm tra kế tiếp chạy sớm hơn, không
 * đụng job hay dữ liệu, nên an toàn kể cả khi nhiều tiến trình dùng chung Redis.
 */
export async function clearQueueStalledChecks(
  client: ScanClient,
  prefix = QUEUE_PREFIX,
): Promise<string[]> {
  const keys: string[] = [];
  for await (const batch of client.scanIterator({
    MATCH: `${prefix}:*:stalled-check`,
    COUNT: 100,
  }))
    keys.push(...([] as string[]).concat(batch));
  const unique = [...new Set(keys)];
  if (unique.length) await client.del(unique);
  return unique;
}
