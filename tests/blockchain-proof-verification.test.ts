import assert from "node:assert/strict";
import test from "node:test";

import {
  ChainReadCache,
  GAP_MESSAGES,
  LINK_REASONS,
  markPolicyOffLinks,
  classifyData,
  classifyLink,
  classifyTransaction,
  compareRelationSet,
  isLinkViolation,
  isViolation,
  publicVerification,
  storedStatus,
  summariseChain,
  unreadableResult,
  unverifiable,
  worstDataResult,
} from "../src/modules/blockchain-proof/blockchain-proof.verification";
import type {
  ChainGap,
  ChainNodeView,
  DataResult,
  LinkInput,
} from "../src/modules/blockchain-proof/blockchain-proof.verification";

const HASH = "0xaa11";
const OTHER = "0xbb22";
const RECORD = "0xrec1";

const input = (over: Partial<Parameters<typeof classifyData>[0]> = {}) =>
  classifyData({
    recomputedHash: HASH,
    onChainHash: HASH,
    storedHash: HASH,
    basis: "LIVE_DATA",
    ...over,
  });

void test("TC1 bản sao hash trong hệ thống bị sửa nhưng dữ liệu còn nguyên là MATCH, không phải MISMATCH", () => {
  const result = input({ storedHash: OTHER });
  assert.equal(result.dataResult, "MATCH");
  assert.equal(result.storedHashDiverged, true);
  assert.equal(storedStatus(result.dataResult), "VERIFIED");
  assert.match(result.reason, /bản sao hash/);
  // Câu trả về không được tố cáo dữ liệu bị sửa.
  assert.doesNotMatch(result.reason, /Dữ liệu hiện tại khác/);
});

void test("TC1b hash khớp cả ba nơi thì không báo lệch bản sao", () => {
  const result = input();
  assert.equal(result.dataResult, "MATCH");
  assert.equal(result.storedHashDiverged, false);
  assert.equal(result.reason, "Dữ liệu khớp với bản ghi trên blockchain");
});

void test("TC1c so sánh hash không phân biệt chữ hoa chữ thường", () => {
  const result = input({ recomputedHash: HASH.toUpperCase() });
  assert.equal(result.dataResult, "MATCH");
  assert.equal(result.storedHashDiverged, false);
});

void test("TC2 dữ liệu nghiệp vụ bị sửa là MISMATCH và nêu tên trường đã đổi", () => {
  const result = input({
    recomputedHash: OTHER,
    changedFields: ["quantity", "note"],
  });
  assert.equal(result.dataResult, "MISMATCH");
  assert.deepEqual(result.changedFields, ["quantity", "note"]);
  assert.match(result.reason, /quantity, note/);
  assert.equal(storedStatus(result.dataResult), "MISMATCH");
});

void test("TC2b dữ liệu bị sửa mà không tính được trường nào vẫn là MISMATCH", () => {
  const result = input({ recomputedHash: OTHER });
  assert.equal(result.dataResult, "MISMATCH");
  assert.deepEqual(result.changedFields, []);
});

void test("TC3 không đọc được blockchain là UNVERIFIABLE, tuyệt đối không phải MISMATCH", () => {
  const result = input({ recomputedHash: OTHER, chainUnreachable: true });
  assert.equal(result.dataResult, "UNVERIFIABLE");
  assert.equal(storedStatus(result.dataResult), "FAILED");
  assert.equal(isViolation(result.dataResult), false);
});

void test("TC3b không dựng lại được dữ liệu là UNVERIFIABLE", () => {
  const result = input({ recomputedHash: null });
  assert.equal(result.dataResult, "UNVERIFIABLE");
  assert.match(result.reason, /Không dựng lại được/);
});

void test("TC4 contract không có bản ghi là INVALID_PROOF", () => {
  const result = input({ onChainHash: null });
  assert.equal(result.dataResult, "INVALID_PROOF");
  assert.equal(isViolation(result.dataResult), true);
  assert.equal(storedStatus(result.dataResult), "MISMATCH");
});

void test("TC5 giao dịch gửi sai hợp đồng là INVALID_PROOF dù hash trong contract vẫn khớp", () => {
  const result = input({ transactionCheck: "WRONG_CONTRACT" });
  assert.equal(result.dataResult, "INVALID_PROOF");
  assert.match(result.reason, /không gửi tới hợp đồng/);
});

void test("TC6 giao dịch ghi bản ghi khác là INVALID_PROOF", () => {
  const result = input({ transactionCheck: "WRONG_RECORD" });
  assert.equal(result.dataResult, "INVALID_PROOF");
  assert.match(result.reason, /không ghi đúng bằng chứng này/);
});

void test("TC6b giao dịch đã lưu không còn trên chain là INVALID_PROOF", () => {
  const result = input({ transactionCheck: "MISSING" });
  assert.equal(result.dataResult, "INVALID_PROOF");
});

void test("TC6c giao dịch sai được xét trước khi so hash, nên không bị hash khớp che đi", () => {
  // Hash khớp hoàn toàn nhưng giao dịch sai: vẫn phải là INVALID_PROOF.
  const result = input({ transactionCheck: "WRONG_RECORD" });
  assert.notEqual(result.dataResult, "MATCH");
});

void test("TC7 giao dịch chưa mined không kết luận dữ liệu sai", () => {
  const result = input({ transactionCheck: "PENDING" });
  assert.equal(result.dataResult, "MATCH");
  assert.equal(result.transactionCheck, "PENDING");
});

void test("TC7b classifyTransaction đọc đúng từng trạng thái giao dịch", () => {
  const expected = { recordId: RECORD, dataHash: HASH };
  assert.equal(classifyTransaction({ state: "pending" }, expected), "PENDING");
  assert.equal(classifyTransaction({ state: "missing" }, expected), "MISSING");
  assert.equal(
    classifyTransaction(
      { state: "mined", toContract: false, event: null },
      expected,
    ),
    "WRONG_CONTRACT",
  );
  // Mined, đúng hợp đồng, nhưng không decode được log thì không gắn được vào bằng chứng này.
  assert.equal(
    classifyTransaction(
      { state: "mined", toContract: true, event: null },
      expected,
    ),
    "WRONG_RECORD",
  );
  assert.equal(
    classifyTransaction(
      {
        state: "mined",
        toContract: true,
        event: { recordId: OTHER, dataHash: HASH },
      },
      expected,
    ),
    "WRONG_RECORD",
  );
  assert.equal(
    classifyTransaction(
      {
        state: "mined",
        toContract: true,
        event: { recordId: RECORD, dataHash: OTHER },
      },
      expected,
    ),
    "WRONG_RECORD",
  );
  assert.equal(
    classifyTransaction(
      {
        state: "mined",
        toContract: true,
        event: { recordId: RECORD.toUpperCase(), dataHash: HASH },
      },
      expected,
    ),
    "CONFIRMED",
  );
});

void test("TC8 ChainReadCache chỉ đọc chain một lần cho mỗi recordId trong cùng lượt", async () => {
  const cache = new ChainReadCache();
  let hashReads = 0;
  let txReads = 0;
  const read = () => {
    hashReads += 1;
    return Promise.resolve({ onChainHash: HASH });
  };
  const lookup = () => {
    txReads += 1;
    return Promise.resolve({ state: "pending" as const });
  };

  const results = await Promise.all([
    cache.hash(RECORD, read),
    cache.hash(RECORD, read),
    cache.hash(OTHER, read),
  ]);
  await cache.hash(RECORD, read);
  await Promise.all([
    cache.transaction("0xtx", lookup),
    cache.transaction("0xtx", lookup),
  ]);

  assert.equal(hashReads, 2);
  assert.equal(txReads, 1);
  assert.deepEqual(
    results.map((item) => item.onChainHash),
    [HASH, HASH, HASH],
  );
});

void test("TC9 worstDataResult lấy giá trị nặng nhất theo đúng thứ tự nghiêm trọng", () => {
  assert.equal(worstDataResult([]), null);
  assert.equal(worstDataResult(["MATCH"]), "MATCH");
  assert.equal(worstDataResult(["MATCH", "NOT_ANCHORED"]), "NOT_ANCHORED");
  assert.equal(worstDataResult(["NOT_ANCHORED", "PENDING"]), "PENDING");
  assert.equal(worstDataResult(["PENDING", "UNVERIFIABLE"]), "UNVERIFIABLE");
  assert.equal(
    worstDataResult(["UNVERIFIABLE", "MISSING_PROOF"]),
    "MISSING_PROOF",
  );
  assert.equal(worstDataResult(["MISSING_PROOF", "MISMATCH"]), "MISMATCH");
  assert.equal(
    worstDataResult(["MATCH", "PENDING", "INVALID_PROOF", "UNVERIFIABLE"]),
    "INVALID_PROOF",
  );
});

void test("TC9b ba giá trị mô tả sự thiếu vắng bằng chứng thì không ghi vào cột trạng thái", () => {
  const unstored: DataResult[] = ["PENDING", "MISSING_PROOF", "NOT_ANCHORED"];
  for (const result of unstored) assert.equal(storedStatus(result), null);
  assert.equal(isViolation("MISMATCH"), true);
  assert.equal(isViolation("INVALID_PROOF"), true);
  assert.equal(isViolation("UNVERIFIABLE"), false);
  assert.equal(isViolation("MATCH"), false);
});

void test("unreadableResult nói đúng trạng thái của bằng chứng chưa đọc được", () => {
  assert.equal(unreadableResult("FAILED").dataResult, "MISSING_PROOF");
  assert.match(unreadableResult("FAILED").reason, /thất bại/);
  assert.equal(unreadableResult("CONFIRMED").dataResult, "UNVERIFIABLE");
  assert.equal(unreadableResult("PREPARED").dataResult, "PENDING");
  assert.equal(unreadableResult("SUBMITTED").dataResult, "PENDING");
  // Không phải lượt kiểm chứng thật, nên không được hiện là đã kiểm chứng.
  assert.equal(unreadableResult("CONFIRMED").live, false);
});

void test("unverifiable giữ nguyên lý do và không đọc thành vi phạm", () => {
  const result = unverifiable("Bằng chứng không khớp hệ thống hiện tại.");
  assert.equal(result.dataResult, "UNVERIFIABLE");
  assert.equal(result.reason, "Bằng chứng không khớp hệ thống hiện tại.");
  assert.equal(result.live, false);
  assert.equal(isViolation(result.dataResult), false);
});

void test("mọi lượt kiểm chứng thật đều mang cờ live và giữ nguyên basis", () => {
  assert.equal(input().live, true);
  assert.equal(input({ basis: "SNAPSHOT" }).basis, "SNAPSHOT");
  assert.equal(input().basis, "LIVE_DATA");
});

void test("lý do của MISMATCH bị giới hạn 500 ký tự để vừa cột trong cơ sở dữ liệu", () => {
  const result = input({
    recomputedHash: OTHER,
    changedFields: Array.from({ length: 200 }, (_, i) => `field${i}`),
  });
  assert.equal(result.dataResult, "MISMATCH");
  assert.ok(result.reason.length <= 500, `dài ${result.reason.length}`);
});

const node = (over: Partial<ChainNodeView> = {}): ChainNodeView => ({
  kind: "deliveries",
  recordId: "rec-1",
  eventType: "DELIVERY_INSPECTED",
  version: 1,
  transactionStatus: "CONFIRMED",
  verification: input(),
  links: [],
  ...over,
});

const verified = (over: Partial<ChainNodeView> = {}) => node(over);
const mismatched = (over: Partial<ChainNodeView> = {}) =>
  node({ verification: input({ recomputedHash: OTHER }), ...over });

void test("TC11 chuỗi rỗng là UNVERIFIABLE, không bao giờ là VERIFIED", () => {
  const summary = summariseChain([]);
  assert.equal(summary.chainResult, "UNVERIFIABLE");
  assert.match(summary.reason, /không có bằng chứng nào/);
  assert.equal(summary.coverage.proofs, 0);
});

void test("TC11b mọi công đoạn khớp và mọi liên kết khớp thì chuỗi là VERIFIED", () => {
  const summary = summariseChain([
    verified({ links: [{ status: "MATCH" }] }),
    verified({ recordId: "rec-2", links: [{ status: "MATCH" }] }),
  ]);
  assert.equal(summary.chainResult, "VERIFIED");
  assert.equal(summary.dataIntegrity.match, 2);
  assert.equal(summary.linkIntegrity.ok, 2);
  assert.equal(summary.coverage.anchored, 2);
});

const gap = (reason: ChainGap["reason"], recordId = "batch-1"): ChainGap => ({
  kind: "cooking-batches",
  recordId,
  reason,
  message: GAP_MESSAGES[reason],
});

void test("BC-08: khâu không ghi theo chính sách làm chuỗi thành PARTIALLY_VERIFIED, không phải VERIFIED", () => {
  const summary = summariseChain(
    [verified({ links: [{ status: "MATCH" }] })],
    [gap("POLICY_OFF")],
  );
  assert.equal(summary.chainResult, "PARTIALLY_VERIFIED");
  assert.match(summary.reason, /không ghi blockchain theo chính sách/);
  assert.deepEqual(
    summary.coverage.gaps.map((item) => item.reason),
    ["POLICY_OFF"],
  );
  const missing = summariseChain(
    [verified({ links: [{ status: "MATCH" }] })],
    [gap("MISSING")],
  );
  assert.equal(missing.chainResult, "PARTIALLY_VERIFIED");
  assert.match(missing.reason, /chưa có bằng chứng/);
});

void test("BC-08: liên kết tới khâu tắt theo chính sách đọc đúng là vậy, và không kéo kết luận về câu chung", () => {
  const unpinned = {
    result: "NOT_LINKED" as const,
    reason: LINK_REASONS.NOT_LINKED,
    sourceProofId: null,
    sourceRecordId: "delivery-1",
  };
  const [marked] = markPolicyOffLinks([unpinned], new Set(["delivery-1"]));
  assert.equal(marked.result, "SOURCE_POLICY_OFF");
  assert.match(marked.reason, /theo chính sách của trường/);
  // Nguồn khác, hoặc nguồn có bằng chứng, hoặc đã ghim hash: giữ nguyên.
  assert.equal(
    markPolicyOffLinks([unpinned], new Set(["other"]))[0].result,
    "NOT_LINKED",
  );
  assert.equal(
    markPolicyOffLinks(
      [{ ...unpinned, sourceProofId: "proof-1" }],
      new Set(["delivery-1"]),
    )[0].result,
    "NOT_LINKED",
  );
  assert.equal(
    markPolicyOffLinks(
      [{ ...unpinned, result: "SOURCE_MISSING" as const }],
      new Set(["delivery-1"]),
    )[0].result,
    "SOURCE_MISSING",
  );

  const summary = summariseChain(
    [
      verified({
        links: [{ status: "NOT_LINKED", result: "SOURCE_POLICY_OFF" }],
      }),
    ],
    [gap("POLICY_OFF", "delivery-1")],
  );
  assert.equal(summary.linkIntegrity.policyOff, 1);
  assert.equal(summary.linkIntegrity.notLinked, 0);
  assert.equal(summary.chainResult, "PARTIALLY_VERIFIED");
  assert.match(summary.reason, /không ghi blockchain theo chính sách/);
});

void test("BC-08: khâu thiếu không che sai lệch; chuỗi toàn khâu tắt thì nói rõ là theo chính sách", () => {
  assert.equal(
    summariseChain([mismatched()], [gap("POLICY_OFF")]).chainResult,
    "INTEGRITY_VIOLATION",
  );
  const allOff = summariseChain(
    [],
    [gap("POLICY_OFF"), gap("POLICY_OFF", "batch-2")],
  );
  assert.equal(allOff.chainResult, "UNVERIFIABLE");
  assert.match(allOff.reason, /không ghi blockchain cho bữa ăn này/);
  assert.match(
    summariseChain([], [gap("UNKNOWN")]).reason,
    /không có bằng chứng nào/,
  );
});

void test("TC12 một công đoạn lệch làm cả chuỗi thành INTEGRITY_VIOLATION", () => {
  const summary = summariseChain([
    verified(),
    mismatched({ recordId: "rec-2" }),
  ]);
  assert.equal(summary.chainResult, "INTEGRITY_VIOLATION");
  assert.equal(summary.dataIntegrity.mismatch, 1);
  assert.equal(summary.dataIntegrity.match, 1);
  assert.match(summary.reason, /không khớp bản ghi/);
});

void test("TC12b liên kết đứt cũng là vi phạm, và câu trả về nói rõ là liên kết", () => {
  const summary = summariseChain([
    verified({ links: [{ status: "MISMATCH" }] }),
  ]);
  assert.equal(summary.chainResult, "INTEGRITY_VIOLATION");
  assert.equal(summary.linkIntegrity.broken, 1);
  assert.match(summary.reason, /Liên kết giữa các công đoạn/);
});

void test("TC13 chưa kiểm chứng trực tiếp thì chuỗi là UNVERIFIABLE, không phải VERIFIED", () => {
  // Không có `verification`: trạng thái dòng quyết định, và không có gì được chứng minh.
  const summary = summariseChain([
    node({ verification: undefined, transactionStatus: "CONFIRMED" }),
  ]);
  assert.equal(summary.chainResult, "UNVERIFIABLE");
  assert.equal(summary.dataIntegrity.unverifiable, 1);
  assert.match(summary.reason, /Chưa kiểm chứng trực tiếp/);
});

void test("TC13b thiếu công đoạn không bị đọc thành vi phạm", () => {
  const summary = summariseChain([
    verified(),
    node({
      recordId: "rec-2",
      eventType: "SAMPLE_STORED",
      transactionStatus: "PREPARED",
      verification: undefined,
    }),
    node({
      recordId: "rec-3",
      eventType: "COOKING_COMPLETED",
      transactionStatus: "FAILED",
      verification: undefined,
    }),
  ]);
  assert.equal(summary.chainResult, "PARTIALLY_VERIFIED");
  assert.deepEqual(summary.coverage.pending, ["SAMPLE_STORED"]);
  assert.deepEqual(summary.coverage.missing, ["COOKING_COMPLETED"]);
  assert.equal(summary.coverage.anchored, 1);
  assert.equal(summary.dataIntegrity.pending, 1);
  assert.equal(summary.dataIntegrity.missingProof, 1);
});

void test("TC13c liên kết NOT_LINKED giữ chuỗi ở PARTIALLY_VERIFIED chứ không hạ thành vi phạm", () => {
  const summary = summariseChain([
    verified({ links: [{ status: "NOT_LINKED" }] }),
  ]);
  assert.equal(summary.chainResult, "PARTIALLY_VERIFIED");
  assert.equal(summary.linkIntegrity.notLinked, 1);
  assert.equal(summary.linkIntegrity.broken, 0);
});

void test("TC14 phiên bản điều chỉnh được nêu ra nhưng không hạ trạng thái chuỗi", () => {
  const summary = summariseChain([
    verified({ version: 3, links: [{ status: "MATCH" }] }),
  ]);
  assert.equal(summary.chainResult, "VERIFIED");
  assert.deepEqual(summary.corrections, [
    { kind: "deliveries", recordId: "rec-1", version: 3 },
  ]);
});

void test("TC14b vi phạm được ưu tiên trên mọi thứ khác", () => {
  const summary = summariseChain([
    mismatched(),
    node({
      recordId: "rec-2",
      transactionStatus: "PREPARED",
      verification: undefined,
    }),
    verified({ recordId: "rec-3", version: 2 }),
  ]);
  assert.equal(summary.chainResult, "INTEGRITY_VIOLATION");
  // Các chiều vẫn tách riêng để đọc được bức tranh đầy đủ.
  assert.equal(summary.dataIntegrity.mismatch, 1);
  assert.equal(summary.dataIntegrity.pending, 1);
  assert.equal(summary.dataIntegrity.match, 1);
  assert.equal(summary.corrections.length, 1);
});

void test("publicVerification bỏ tên cột đã đổi và câu liệt kê chúng", () => {
  const detailed = input({
    recomputedHash: OTHER,
    changedFields: ["vehiclePlate", "receivedAt"],
  });
  assert.match(detailed.reason, /vehiclePlate/);
  const open = publicVerification(detailed);
  assert.deepEqual(open.changedFields, []);
  assert.doesNotMatch(open.reason, /vehiclePlate/);
  assert.equal(open.dataResult, "MISMATCH");
  // Hash và kết quả giao dịch vẫn giữ: chúng đã công khai trên blockchain.
  assert.equal(open.onChainHash, detailed.onChainHash);
  assert.equal(open.transactionCheck, detailed.transactionCheck);
});

void test("publicVerification giữ nguyên câu khi nó không nêu tên cột nào", () => {
  const open = publicVerification(input({ storedHash: OTHER }));
  assert.match(open.reason, /bản sao hash/);
});

const link = (over: Partial<LinkInput> = {}) =>
  classifyLink({
    includedHash: HASH,
    sourceFound: true,
    sourceRecordMatches: true,
    sourceTransactionStatus: "CONFIRMED",
    sourceOnChainHash: HASH,
    ...over,
  });

void test("TC16 liên kết so hash Include với hash của nguồn trên chain, không so với bản sao trong hệ thống", () => {
  assert.equal(link().result, "MATCH");
  // Hash Include khác hash nguồn trên chain: liên kết đứt.
  assert.equal(link({ sourceOnChainHash: OTHER }).result, "MISMATCH");
  assert.match(link({ sourceOnChainHash: OTHER }).reason, /trên blockchain/);
});

void test("TC17 tham chiếu trỏ tới bằng chứng của bản ghi khác là WRONG_SOURCE", () => {
  const result = link({ sourceRecordMatches: false });
  assert.equal(result.result, "WRONG_SOURCE");
  assert.equal(isLinkViolation(result.result), true);
  assert.match(result.reason, /bản ghi khác/);
});

void test("TC18 nguồn chưa neo hoặc không tìm thấy không bị đọc thành vi phạm", () => {
  const pending = link({ sourceTransactionStatus: "PREPARED" });
  assert.equal(pending.result, "SOURCE_PENDING");
  assert.equal(isLinkViolation(pending.result), false);

  const failed = link({ sourceTransactionStatus: "FAILED" });
  assert.equal(failed.result, "SOURCE_MISSING");
  assert.match(failed.reason, /thất bại/);

  const gone = link({ sourceFound: false });
  assert.equal(gone.result, "SOURCE_MISSING");
  assert.equal(isLinkViolation(gone.result), false);
});

void test("TC18b tham chiếu rỗng là NOT_LINKED, không phải lỗi", () => {
  const result = link({ includedHash: null });
  assert.equal(result.result, "NOT_LINKED");
  assert.equal(isLinkViolation(result.result), false);
  assert.match(result.reason, /trước khi có liên kết/);
});

void test("TC19 không đọc được chain cho nguồn là UNVERIFIABLE, không phải MISMATCH", () => {
  const down = link({ chainUnreachable: true, sourceOnChainHash: null });
  assert.equal(down.result, "UNVERIFIABLE");
  assert.match(down.reason, /Không kết nối được/);
});

void test("TC19b nguồn báo đã neo nhưng contract không có bản ghi thì liên kết là UNVERIFIABLE", () => {
  // Không tính đây là vi phạm liên kết: kiểm chứng dữ liệu của chính nguồn đã
  // báo INVALID_PROOF, đếm hai lần sẽ nói thành hai lỗi khác nhau.
  const orphan = link({ sourceOnChainHash: null });
  assert.equal(orphan.result, "UNVERIFIABLE");
  assert.equal(isLinkViolation(orphan.result), false);
  assert.match(orphan.reason, /Không tìm thấy bằng chứng nguồn/);
});

void test("TC20 tổng hợp chuỗi đọc result của liên kết, và WRONG_SOURCE là vi phạm", () => {
  const broken = summariseChain([
    node({ links: [{ status: "MATCH", result: "WRONG_SOURCE" }] }),
  ]);
  assert.equal(broken.chainResult, "INTEGRITY_VIOLATION");
  assert.equal(broken.linkIntegrity.broken, 1);

  // Liên kết chưa chứng minh được giữ chuỗi ở PARTIALLY_VERIFIED.
  const unproven = summariseChain([
    node({ links: [{ status: "MATCH", result: "SOURCE_PENDING" }] }),
  ]);
  assert.equal(unproven.chainResult, "PARTIALLY_VERIFIED");
  assert.equal(unproven.linkIntegrity.unverifiable, 1);
  assert.equal(unproven.linkIntegrity.ok, 0);
});

void test("TC20b chuỗi chỉ VERIFIED khi mọi liên kết đã thật sự khớp", () => {
  assert.equal(
    summariseChain([node({ links: [{ status: "MATCH", result: "MATCH" }] })])
      .chainResult,
    "VERIFIED",
  );
  assert.equal(
    summariseChain([
      node({ links: [{ status: "MATCH", result: "UNVERIFIABLE" }] }),
    ]).chainResult,
    "PARTIALLY_VERIFIED",
  );
});

void test("TC23 lô được thêm vào mẻ sau khi neo là MISSING_LINK, không nhìn ra được nếu chỉ đi theo từng tham chiếu", () => {
  const found = compareRelationSet({
    anchored: ["lot-1"],
    actual: new Set(["lot-1", "lot-2"]),
    field: (id) => `lots.${id}`,
  });
  assert.deepEqual(found, [
    { field: "lots.lot-2", id: "lot-2", result: "MISSING_LINK" },
  ]);
  assert.equal(isLinkViolation("MISSING_LINK"), true);
});

void test("TC23b lô có trong bằng chứng nhưng không còn trong dữ liệu nghiệp vụ là EXTRA_LINK", () => {
  const found = compareRelationSet({
    anchored: ["lot-1", "lot-2"],
    actual: new Set(["lot-1"]),
    field: (id) => `lots.${id}`,
  });
  assert.deepEqual(found, [
    { field: "lots.lot-2", id: "lot-2", result: "EXTRA_LINK" },
  ]);
  assert.equal(isLinkViolation("EXTRA_LINK"), true);
});

void test("TC23c hai tập trùng nhau thì không báo gì", () => {
  assert.deepEqual(
    compareRelationSet({
      anchored: ["a", "b"],
      actual: new Set(["b", "a"]),
      field: (id) => id,
    }),
    [],
  );
});

void test("TC24 không đọc được quan hệ nghiệp vụ thì im lặng, không coi mọi quan hệ đã neo là dư", () => {
  assert.deepEqual(
    compareRelationSet({
      anchored: ["lot-1", "lot-2"],
      actual: null,
      field: (id) => id,
    }),
    [],
  );
});

void test("TC24b tập nghiệp vụ rỗng khác với tập chưa đọc", () => {
  const found = compareRelationSet({
    anchored: ["lot-1"],
    actual: new Set<string>(),
    field: (id) => id,
  });
  assert.deepEqual(found, [
    { field: "lot-1", id: "lot-1", result: "EXTRA_LINK" },
  ]);
});

void test("TC25 lệch tập quan hệ đưa chuỗi về INTEGRITY_VIOLATION", () => {
  const summary = summariseChain([
    node({ links: [{ status: "MISMATCH", result: "MISSING_LINK" }] }),
  ]);
  assert.equal(summary.chainResult, "INTEGRITY_VIOLATION");
  assert.equal(summary.linkIntegrity.broken, 1);
});
