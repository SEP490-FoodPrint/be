import type { z } from "zod";
import type {
  createFromRequestBodySchema,
  createStandaloneBodySchema,
  createSupplierOrderBodySchema,
  dispatchSupplierOrderBodySchema,
  requestSourceSelectionSchema,
  standaloneDeliveryItemSchema,
  supplierIngredientOptionsQuerySchema,
  supplierOrderDetailParamsSchema,
  supplierOrderEmptyQuerySchema,
  supplierOrderLabelsQuerySchema,
  supplierOrderListQuerySchema,
  supplierOrderOptionsQuerySchema,
  supplierSchoolOptionsQuerySchema,
  supplierSourceFacilityOptionsQuerySchema,
  supplierTopUpSchema,
} from "./supplier-order.validation";

export type RequestSourceSelectionDTO = z.infer<
  typeof requestSourceSelectionSchema
>;

export type StandaloneDeliveryItemDTO = z.infer<
  typeof standaloneDeliveryItemSchema
>;

export type CreateFromRequestBodyDTO = z.infer<
  typeof createFromRequestBodySchema
>;

export type CreateStandaloneBodyDTO = z.infer<
  typeof createStandaloneBodySchema
>;

export type CreateSupplierOrderBodyDTO = z.infer<
  typeof createSupplierOrderBodySchema
>;

export type CreateSupplierOrderRequestDTO = {
  idempotencyKey: string;
  body: CreateSupplierOrderBodyDTO;
};

export type SupplierOrderOptionsQueryDTO = z.infer<
  typeof supplierOrderOptionsQuerySchema
>;

export type SupplierIngredientOptionsQueryDTO = z.infer<
  typeof supplierIngredientOptionsQuerySchema
>;

export type SupplierSourceFacilityOptionsQueryDTO = z.infer<
  typeof supplierSourceFacilityOptionsQuerySchema
>;

export type SupplierSchoolOptionsQueryDTO = z.infer<
  typeof supplierSchoolOptionsQuerySchema
>;

export type SupplierOrderLabelsQueryDTO = z.infer<
  typeof supplierOrderLabelsQuerySchema
>;

export type SupplierOrderListQueryDTO = z.infer<
  typeof supplierOrderListQuerySchema
>;

export type SupplierOrderDetailParamsDTO = z.infer<
  typeof supplierOrderDetailParamsSchema
>;

export type SupplierOrderEmptyQueryDTO = z.infer<
  typeof supplierOrderEmptyQuerySchema
>;

export type DispatchSupplierOrderBodyDTO = z.infer<
  typeof dispatchSupplierOrderBodySchema
>;
export type SupplierTopUpDTO = z.infer<typeof supplierTopUpSchema>;
