import { objectBody } from "../../utils/auth-validation";
import { HttpError } from "../../utils/http-error";

/** POST /meal-pauses/:id/resume */
export function resumePayload(value: unknown) {
  const body = objectBody(value, ["resumeOn"]);
  const text = body.resumeOn;
  if (typeof text !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(text))
    throw new HttpError(
      400,
      "Ngày ăn bán trú trở lại không hợp lệ (định dạng YYYY-MM-DD).",
    );
  const resumeOn = new Date(`${text}T00:00:00.000Z`);
  if (
    Number.isNaN(resumeOn.getTime()) ||
    resumeOn.toISOString().slice(0, 10) !== text
  )
    throw new HttpError(400, "Ngày ăn bán trú trở lại không hợp lệ.");
  return { resumeOn };
}
