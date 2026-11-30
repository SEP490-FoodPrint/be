import type { RecordPhoto } from "../../src/utils/record-photo";

// Trả kết quả kiểm nhận cần ký URL ảnh (tính toán cục bộ, không gọi mạng); CI không có cấu hình Cloudinary.
process.env.CLOUDINARY_CLOUD_NAME ||= "test-cloud";
process.env.CLOUDINARY_API_KEY ||= "test-key";
process.env.CLOUDINARY_API_SECRET ||= "test-secret";

/** Ảnh mẫu cho test kiểm nhận không xét tới ảnh. */
export const TEST_INSPECTION_PHOTO: RecordPhoto = {
  photoPublicId: "test/inspection-photo.jpg",
  photoHash: "a".repeat(64),
};

/**
 * Gọi decide không truyền ảnh thì gắn ảnh mẫu (người duyệt chính và "Không đạt" bắt buộc ảnh).
 * Truyền `null` để thử trường hợp không có ảnh.
 */
export function withInspectionPhoto<
  S extends {
    decide: (
      id: string,
      input: never,
      principal: never,
      photo?: RecordPhoto | null,
    ) => unknown;
  },
>(service: S): S {
  const decide = (...args: Parameters<S["decide"]>) => {
    const [id, input, principal, photo] = args;
    return service.decide(
      id,
      input,
      principal,
      photo === undefined ? TEST_INSPECTION_PHOTO : photo,
    );
  };
  return { ...service, decide };
}
