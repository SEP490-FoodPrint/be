import type { Prisma, PrismaClient } from "../generated/prisma/client";
import { getPrisma } from "./database";
import { HttpError } from "./http-error";

export async function withReadTransaction<T>(
  operation: (tx: Prisma.TransactionClient) => Promise<T>,
  connect: () => Promise<PrismaClient> = getPrisma,
): Promise<T> {
  try {
    const client = await connect();
    // Mặc định Prisma cắt transaction sau 5s; các màn đọc nhiều bảng (vd. phân bổ suất) vượt mốc này trên DB cloud.
    return await client.$transaction(operation, {
      isolationLevel: "RepeatableRead",
      maxWait: 10_000,
      timeout: 30_000,
    });
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw new HttpError(503, "Không thể tải dữ liệu. Vui lòng thử lại sau.");
  }
}
