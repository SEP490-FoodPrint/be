import type { z } from "zod";
import type {
  addContractItemSourceBodySchema,
  contractItemSourceParamsSchema,
  contractItemsSchema,
  ingredientHandlingParamsSchema,
  ingredientHandlingSchema,
  orderDraftSchema,
  orderSendParamsSchema,
  orderSendSchema,
  removeContractItemSourceParamsSchema,
} from "./supplier-onboarding.validation";

export type OrderDraftRequestDTO = z.infer<typeof orderDraftSchema>;
export type OrderSendParamsRequestDTO = z.infer<typeof orderSendParamsSchema>;
export type OrderSendRequestDTO = z.infer<typeof orderSendSchema>;
export type ContractItemsRequestDTO = z.infer<typeof contractItemsSchema>;
export type ContractItemSourceParamsRequestDTO = z.infer<
  typeof contractItemSourceParamsSchema
>;
export type AddContractItemSourceBodyRequestDTO = z.infer<
  typeof addContractItemSourceBodySchema
>;
export type RemoveContractItemSourceParamsRequestDTO = z.infer<
  typeof removeContractItemSourceParamsSchema
>;
export type IngredientHandlingParamsRequestDTO = z.infer<
  typeof ingredientHandlingParamsSchema
>;
export type IngredientHandlingRequestDTO = z.infer<
  typeof ingredientHandlingSchema
>;
