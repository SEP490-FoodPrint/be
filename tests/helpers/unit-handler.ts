import type { Request, Response, RequestHandler } from "express";
import type { AuthPrincipal } from "../../src/types/auth";
import type { PrismaClient } from "../../src/generated/prisma/client";
import { testStaff } from "./authorization";

export function schoolFixture(permissions: string[], tables: object) {
  const principal = { ...testStaff, permissions };
  const tx = {
    $queryRaw: () => [],
    user: {
      findUnique: () => ({
        ...principal,
        status: "ACTIVE",
        permissionDenials: [],
        Role: {
          code: principal.role,
          type: "SCHOOL",
          rolePermissions: permissions.map((code) => ({
            permission: { code, isActive: true },
          })),
        },
      }),
    },
    school: { findUnique: () => ({ status: "ACTIVE" }) },
    ...tables,
  };
  const connect = () =>
    Promise.resolve({
      $transaction: (operation: (client: typeof tx) => unknown) =>
        operation(tx),
    } as unknown as PrismaClient);
  return { principal, connect };
}

export function callHandler(
  handler: RequestHandler,
  body: unknown,
  auth?: AuthPrincipal,
) {
  return new Promise<{ statusCode: number; data: unknown; message: string }>(
    (resolve, reject) => {
      const response = { status: () => response, json: resolve };
      handler(
        { body, auth } as Request,
        response as unknown as Response,
        reject,
      );
    },
  );
}
