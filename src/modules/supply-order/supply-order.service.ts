import type { Prisma } from "../../generated/prisma/client";
import { ORG_TYPES, ROLES } from "../../constants/roles";
import type { AuthPrincipal } from "../../types/auth";
import {
  getDeliveryStatusLabel,
  resolveSupplierDeliveryNextAction,
} from "../../utils/delivery-status";
import {
  hasSupplierOrderManagePermission,
  hasSupplierOrderReadPermission,
  listScopes,
} from "../../utils/resource-access";
import { readListPage } from "../../utils/list-query";
import {
  assertPermission,
  authorizationTransaction,
  databaseOperation,
} from "../../utils/authorization";
import { HttpError } from "../../utils/http-error";
import { requiresSupplyRoundSampleStep } from "../school-time-window/batch1-meal";
import { createIntakeAccessService } from "../account-lifecycle/intake-access.service";
import {
  createSupplyOrderRepository,
  type SupplyOrderRepository,
  type AcceptedOrderRow,
  type SupplierOrderListRow,
  type SupplierOrderDetailRow,
} from "./supply-order.repository";
import type {
  SupplyOrderAcceptParamsRequestDTO,
  SupplyOrderListRequestDTO,
  SupplyOrderDetailParamsRequestDTO,
} from "./supply-order.request.dto";
import type {
  SupplyOrderAcceptResponseDTO,
  SupplyOrderListResponseDTO,
  SupplierOrderListItemResponseDTO,
  SupplierOrderListResponseDTO,
  SupplierOrderDetailResponseDTO,
  SupplyOrderProgressResponseDTO,
  OrderTypeValue,
} from "./supply-order.response.dto";

type Dependencies = {
  transaction: <T>(
    fn: (tx: Prisma.TransactionClient) => Promise<T>,
  ) => Promise<T>;
  guard: Pick<ReturnType<typeof createIntakeAccessService>, "assertAccess">;
};
function mapAccepted(order: AcceptedOrderRow): SupplyOrderAcceptResponseDTO {
  return {
    id: order.id,
    status: order.status,
    acceptedByUserId: order.acceptedByUserId,
    acceptedAt: order.acceptedAt?.toISOString() ?? null,
  };
}
function assertSupplierActor(
  principal: AuthPrincipal,
): asserts principal is AuthPrincipal & { supplierId: string } {
  if (
    principal.orgType !== ORG_TYPES.SUPPLIER ||
    !principal.supplierId ||
    principal.schoolId !== null ||
    principal.communeFoodSafetyUnitId !== null ||
    (principal.role !== ROLES.INGREDIENT_SUPPLIER_ADMIN &&
      principal.role !== ROLES.INGREDIENT_SUPPLIER_STAFF)
  )
    throw new HttpError(
      403,
      "Thao tác yêu cầu admin hoặc nhân viên nhà cung cấp",
    );
}
function mapSupplierOrderProgress(
  order: SupplierOrderListRow,
  principal: AuthPrincipal,
): SupplyOrderProgressResponseDTO | null {
  const canManage = hasSupplierOrderManagePermission(principal);
  const canRead = hasSupplierOrderReadPermission(principal);
  const deliveries = order.deliveries ?? [];
  if (deliveries.length === 0) {
    if (
      order._count.deliveries === 0 &&
      (order.status === "ACCEPTED" || order.status === "IN_PROGRESS")
    ) {
      return {
        stage: "CONFIRMED",
        statusLabel: "Đã xác nhận",
        deliveryId: null,
        nextAction: canManage ? "ADD_INGREDIENTS" : "NONE",
      };
    }
    return null;
  }
  const hasRejected = deliveries.some((row) => row.status === "REJECTED");
  if (
    !hasRejected &&
    (order._count.deliveries !== 1 || deliveries.length !== 1)
  ) {
    return null;
  }
  const delivery = deliveries[0];
  return {
    stage: delivery.status,
    statusLabel: getDeliveryStatusLabel(delivery.status),
    deliveryId: delivery.id,
    nextAction: resolveSupplierDeliveryNextAction({
      workflowVersion: delivery.workflowVersion,
      status: delivery.status,
      supplyRequestStatus: order.status,
      canManage,
      canRead,
    }),
  };
}
function mapOrderTypeBatch(row: {
  orderType: OrderTypeValue | null;
  batchNo: number | null;
}) {
  return {
    orderType: row.orderType,
    orderTypeLabel:
      row.orderType === "DRY_STOCK"
        ? "Đồ lưu kho"
        : row.orderType === "DIRECT_USE"
          ? "Đồ tươi"
          : null,
    batchNo: row.batchNo,
    batchLabel:
      row.batchNo === 1 ? "Đợt 1" : row.batchNo === 2 ? "Đợt 2" : null,
  };
}
function mapSupplierList(
  order: SupplierOrderListRow,
  principal: AuthPrincipal,
): SupplierOrderListItemResponseDTO {
  const deliveries = order.deliveries ?? [];
  const latestDelivery = deliveries[0];
  const rejectedCount = deliveries.filter(
    (row) => row.status === "REJECTED",
  ).length;
  const pendingRedeliveryId =
    order.status === "IN_PROGRESS" &&
    latestDelivery?.status === "REJECTED" &&
    rejectedCount <= 2 &&
    hasSupplierOrderManagePermission(principal)
      ? latestDelivery.id
      : null;
  return {
    id: order.id,
    requestNo: order.requestNo,
    schoolId: order.schoolId,
    supplierId: order.supplierId,
    schoolName: order.School.name,
    status: order.status,
    ...mapOrderTypeBatch(order),
    orderProgress: mapSupplierOrderProgress(order, principal),
    ...(pendingRedeliveryId ? { pendingRedeliveryId } : {}),
    requestedDeliveryDate:
      order.requestedDeliveryDate?.toISOString().slice(0, 10) ?? null,
    sentAt: order.sentAt?.toISOString() ?? null,
    acceptedAt: order.acceptedAt?.toISOString() ?? null,
    createdAt: order.createdAt.toISOString(),
    updatedAt: order.updatedAt.toISOString(),
  };
}
export function createSupplyOrderService(
  repository: SupplyOrderRepository = createSupplyOrderRepository(),
  dependencies?: Dependencies,
) {
  const transaction: Dependencies["transaction"] =
    dependencies?.transaction ??
    (async (fn) =>
      authorizationTransaction(
        await databaseOperation(() => repository.connect()),
        fn,
      ));
  const guard = dependencies?.guard ?? createIntakeAccessService();
  return {
    async getAll(
      query: SupplyOrderListRequestDTO,
      principal: AuthPrincipal,
    ): Promise<SupplyOrderListResponseDTO | SupplierOrderListResponseDTO> {
      if (principal.orgType === ORG_TYPES.SUPPLIER) {
        assertSupplierActor(principal);
        const scope = listScopes["supply-order"](principal);
        const page = await readListPage(
          () => repository.listForSupplier(query, scope),
          { page: query.page, limit: query.limit },
        );
        return {
          items: page.items.map((row) => mapSupplierList(row, principal)),
          pagination: page.pagination,
        };
      }
      const scope = listScopes["supply-order"](principal);
      if (query.status !== undefined)
        throw new HttpError(400, "Yêu cầu không hợp lệ.");
      if (query.include === "items") {
        const detailed = await readListPage(
          () => repository.listWithItems(query, scope),
          query,
        );
        return {
          items: detailed.items.map((row) => ({
            id: row.id,
            requestNo: row.requestNo,
            schoolId: row.schoolId,
            supplierId: row.supplierId,
            status: row.status,
            ...mapOrderTypeBatch(row),
            // specs/batch1-auto-send-run: đơn hệ thống tự gửi, trường không sửa/hủy.
            autoSent: row.autoSent,
            acceptedAt: row.acceptedAt?.toISOString() ?? null,
            createdAt: row.createdAt.toISOString(),
            updatedAt: row.updatedAt.toISOString(),
            requestedDeliveryDate:
              row.requestedDeliveryDate?.toISOString().slice(0, 10) ?? null,
            sentAt: row.sentAt?.toISOString() ?? null,
            note: row.note,
            supplierName: row.Supplier.name,
            supplierPhone: row.Supplier.phone,
            items: row.supplyRequestItems.map((item) => ({
              id: item.id,
              ingredientEntryId: item.ingredientEntryId,
              ingredientName: item.IngredientEntry.Ingredient.name,
              handlingType: item.IngredientEntry.handlingType,
              requestedQuantity: item.requestedQuantity.toString(),
              ...(item.sampleTopUpQuantity?.gt(0)
                ? { sampleTopUpQuantity: item.sampleTopUpQuantity.toString() }
                : {}),
              // V4: phần tách của Đợt 2 chỉ kho trường thấy.
              ...(item.carryOverQuantity?.gt(0)
                ? { carryOverQuantity: item.carryOverQuantity.toString() }
                : {}),
              ...(item.sampleCompensationQuantity?.gt(0)
                ? {
                    sampleCompensationQuantity:
                      item.sampleCompensationQuantity.toString(),
                  }
                : {}),
              unit: item.unit,
              note: item.note,
            })),
          })),
          pagination: detailed.pagination,
        };
      }
      const page = await readListPage(
        () => repository.list(query, scope),
        query,
      );
      return {
        items: page.items.map((row) => ({
          id: row.id,
          requestNo: row.requestNo,
          schoolId: row.schoolId,
          supplierId: row.supplierId,
          status: row.status,
          ...mapOrderTypeBatch(row),
          // specs/batch1-auto-send-run: đơn hệ thống tự gửi, trường không sửa/hủy.
          autoSent: row.autoSent,
          acceptedAt: row.acceptedAt?.toISOString() ?? null,
          createdAt: row.createdAt.toISOString(),
          updatedAt: row.updatedAt.toISOString(),
        })),
        pagination: page.pagination,
      };
    },
    async getDetail(
      params: SupplyOrderDetailParamsRequestDTO,
      principal: AuthPrincipal,
    ): Promise<SupplierOrderDetailResponseDTO> {
      assertPermission(principal, "supply_request.view");
      if (principal.orgType === ORG_TYPES.SUPPLIER) {
        assertSupplierActor(principal);
      } else if (principal.orgType === ORG_TYPES.SCHOOL) {
        if (!principal.schoolId) {
          throw new HttpError(403, "Chỉ dành cho nhân viên trường học");
        }
      } else {
        throw new HttpError(403, "Không có quyền truy cập");
      }
      const order = await databaseOperation<SupplierOrderDetailRow | null>(
        async () => {
          if (
            principal.orgType === ORG_TYPES.SUPPLIER &&
            principal.supplierId
          ) {
            return repository.findDetailForSupplier(
              params.id,
              principal.supplierId,
            );
          }
          if (principal.orgType === ORG_TYPES.SCHOOL && principal.schoolId) {
            return repository.findDetailForSchool(
              params.id,
              principal.schoolId,
            );
          }
          return repository.findDetailById(params.id);
        },
      );
      if (!order) throw new HttpError(404, "Không tìm thấy đơn đặt hàng");
      const checkBatch1Sample =
        order.orderType === "DIRECT_USE" &&
        order.batchNo === 1 &&
        order.School.cookingMode === "SEPARATE_BY_LOT" &&
        Boolean(order.requestedDeliveryDate) &&
        (order.supplyRequestItems?.length ?? 0) > 0;
      const batch1MealIngredientEntryIds = checkBatch1Sample
        ? ((await databaseOperation(async () =>
            repository.findBatch1MealIngredientIds?.(
              order.schoolId,
              order.requestedDeliveryDate!,
            ),
          )) ?? new Set<string>())
        : new Set<string>();
      const dispatchDueAt = await databaseOperation(async () =>
        repository.findDispatchDueAt?.({
          schoolId: order.schoolId,
          batchNo: order.batchNo,
          requestedDeliveryDate: order.requestedDeliveryDate,
        }),
      );
      return {
        ...mapSupplierList(order, principal),
        dispatchDueAt: dispatchDueAt?.toISOString() ?? null,
        // Đợt 2 nấu riêng hoặc Đợt 1 nấu riêng có nguyên liệu thuộc món bữa Đợt 1 đi luồng 4 bước (D1, D2).
        requiresSampleStep: requiresSupplyRoundSampleStep({
          orderType: order.orderType,
          batchNo: order.batchNo,
          cookingMode: order.School.cookingMode,
          requestedDeliveryDate: order.requestedDeliveryDate,
          requestIngredientEntryIds: (order.supplyRequestItems ?? []).map(
            (item) => item.ingredientEntryId,
          ),
          batch1MealIngredientEntryIds,
        }),
        note: order.note,
        acceptedByUserId: order.acceptedByUserId,
        items: (order.supplyRequestItems ?? []).map((item) => ({
          id: item.id,
          ingredientEntryId: item.ingredientEntryId,
          ingredientName:
            item.IngredientEntry?.Ingredient?.name ?? "Nguyên liệu",
          // Đồ lưu kho (DRY_STOCK) bắt buộc NCC nhập ngày sản xuất và hạn dùng của lô khi tạo chuyến giao.
          handlingType: item.IngredientEntry?.handlingType ?? null,
          requestedQuantity: item.requestedQuantity.toString(),
          ...(item.sampleTopUpQuantity?.gt(0)
            ? { sampleTopUpQuantity: item.sampleTopUpQuantity.toString() }
            : {}),
          unit: item.unit,
          note: item.note,
        })),
      };
    },
    async accept(
      params: SupplyOrderAcceptParamsRequestDTO,
      principal: AuthPrincipal,
    ): Promise<SupplyOrderAcceptResponseDTO> {
      assertSupplierActor(principal);
      assertPermission(principal, "supply_request.accept");
      return transaction(async (tx) => {
        const actor = await guard.assertAccess(tx, principal, {
          operation: "SUPPLIER_ACCEPT_ORDER",
          orderId: params.id,
        });
        assertSupplierActor(actor);
        assertPermission(actor, "supply_request.accept");
        if (
          actor.id !== principal.id ||
          actor.supplierId !== principal.supplierId ||
          actor.role !== principal.role ||
          actor.roleId !== principal.roleId
        )
          throw new HttpError(
            403,
            "Quyền tài khoản vừa thay đổi. Tải lại trang.",
          );
        const order = await repository.findForSupplier(
          tx,
          params.id,
          actor.supplierId,
        );
        if (!order || order.status === "DRAFT")
          throw new HttpError(404, "Không tìm thấy đơn đặt hàng");
        if (order.status === "ACCEPTED" || order.status === "IN_PROGRESS")
          return mapAccepted(order);
        // Đơn ngày của yêu cầu tuần chỉ tiếp nhận cả tuần (specs/weekly-batch1-order FR-006).
        if (order.weekId)
          throw new HttpError(
            409,
            'Đơn thuộc yêu cầu Đợt 1 theo tuần: tiếp nhận ở mục "Đợt 1 theo tuần".',
          );
        if (order.status !== "SENT")
          throw new HttpError(409, "Đơn hàng không ở trạng thái chờ nhận");
        const count = await repository.accept(
          tx,
          order.id,
          actor.supplierId,
          actor.id,
          new Date(),
        );
        if (count !== 1)
          throw new HttpError(409, "Trạng thái đơn hàng đã thay đổi");
        const updated = await repository.findForSupplier(
          tx,
          order.id,
          actor.supplierId,
        );
        if (!updated) throw new HttpError(409, "Không thể xác nhận đơn hàng");
        return mapAccepted(updated);
      });
    },
  };
}
export const supplyOrderService = createSupplyOrderService();
export type SupplyOrderService = ReturnType<typeof createSupplyOrderService>;
