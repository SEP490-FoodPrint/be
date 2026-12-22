import assert from "node:assert/strict";
import test from "node:test";
import {
  describeUploadError,
  logUploadError,
} from "../src/utils/upload-error-log";

void test("mô tả lỗi Cloudinary gồm mã HTTP và thông điệp, che khóa bí mật", () => {
  const previous = process.env.CLOUDINARY_API_SECRET;
  process.env.CLOUDINARY_API_SECRET = "very-secret-value";
  try {
    const error = Object.assign(
      new Error("Invalid Signature very-secret-value. String to sign"),
      { name: "Error", http_code: 401 },
    );
    assert.deepEqual(describeUploadError(error), {
      name: "Error",
      httpCode: 401,
      message: "Invalid Signature [redacted]. String to sign",
    });
    // Lỗi dạng { error: { message, http_code } } của SDK.
    assert.deepEqual(
      describeUploadError({
        error: { message: "Request Timeout", http_code: 499 },
      }),
      { name: "object", httpCode: 499, message: "Request Timeout" },
    );
  } finally {
    if (previous === undefined) delete process.env.CLOUDINARY_API_SECRET;
    else process.env.CLOUDINARY_API_SECRET = previous;
  }
});

void test("logUploadError ghi phạm vi và ngữ cảnh tệp", () => {
  const lines: unknown[][] = [];
  logUploadError(
    "document upload",
    new Error("socket hang up"),
    { bytes: 1200 },
    (...args) => lines.push(args),
  );
  assert.deepEqual(lines, [
    [
      "[upload] document upload failed",
      { bytes: 1200, name: "Error", httpCode: null, message: "socket hang up" },
    ],
  ]);
});
