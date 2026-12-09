/** Sự kiện của luồng Đợt 2 nấu riêng, gom trong transaction để gửi mail sau khi commit (BUG-2 mục 7). */
export interface RoundEvents {
  /** Món vừa chuyển sang chờ kho duyệt bổ sung lưu mẫu. */
  pendingDishes: { roundId: string; dishId: string; planVersion: string }[];
  /** Chuyến vừa đổi giai đoạn chuẩn bị. */
  stageChanges: {
    deliveryId: string;
    from: string | null;
    to: "PENDING_WAREHOUSE" | "TOP_UP_PENDING" | "READY_TO_DISPATCH";
    /** TASK-30: chuyến sẵn sàng giao có phần lấy thêm cho lưu mẫu do hệ thống tự cộng. */
    topUp?: boolean;
  }[];
}

export const newRoundEvents = (): RoundEvents => ({
  pendingDishes: [],
  stageChanges: [],
});
