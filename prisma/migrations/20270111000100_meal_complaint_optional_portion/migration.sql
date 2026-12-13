-- Allow meal complaints (C01/C03) to be submitted without linking a specific daily meal portion.
ALTER TABLE "foodprint"."meal_complaints"
  ALTER COLUMN "daily_meal_portion_id" DROP NOT NULL;
