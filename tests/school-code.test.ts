import assert from "node:assert/strict";
import { test } from "node:test";
import {
  generateBaseSchoolCode,
  pickUniqueSchoolCode,
} from "../src/utils/school-code";

void test("sinh mã trường chuẩn theo cấp học và tên tiếng Việt", () => {
  assert.equal(generateBaseSchoolCode("Tiểu học Minh Khai"), "thminhkhai");
  assert.equal(
    generateBaseSchoolCode("Trường Tiểu học Minh Khai"),
    "thminhkhai",
  );
  assert.equal(
    generateBaseSchoolCode("Trường Tiểu học Minh Khai 1"),
    "thminhkhai-01",
  );
  assert.equal(
    generateBaseSchoolCode("Trường Mẫu giáo Minh Khai"),
    "mgminhkhai",
  );
  assert.equal(generateBaseSchoolCode("Trường Mầm non Tuổi Thơ"), "mntuoitho");
  assert.equal(generateBaseSchoolCode("THPT Quốc Oai 3"), "thptquocoai-03");
  assert.equal(generateBaseSchoolCode("Trường THCS Đống Đa"), "thcsdongda");
  assert.equal(
    generateBaseSchoolCode("Trường Tiểu học Marie Curie"),
    "thmariecurie",
  );
});

void test("tránh trùng mã trường không phân biệt hoa/thường bằng hậu tố tuần tự", () => {
  assert.equal(pickUniqueSchoolCode("thminhkhai", []), "thminhkhai");
  assert.equal(
    pickUniqueSchoolCode("thminhkhai", ["THMINHKHAI"]),
    "thminhkhai-01",
  );
  assert.equal(
    pickUniqueSchoolCode("thminhkhai", ["thminhkhai", "thminhkhai-01"]),
    "thminhkhai-02",
  );
  assert.equal(
    pickUniqueSchoolCode("thminhkhai-01", ["thminhkhai-01"]),
    "thminhkhai-02",
  );
});
