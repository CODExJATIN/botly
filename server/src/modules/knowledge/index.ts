import { z } from "zod";
import { Readable } from "node:stream";
import csv from "csv-parser";
import { AppError } from "../../shared/errors.js";
const text = z.string().trim().min(1);
export const rows = z
  .array(z.object({ input: text, output: text }))
  .min(1)
  .max(500);
export function parse(value: unknown) {
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      throw new AppError("VALIDATION_ERROR");
    }
  }
  return rows.parse(value);
}
export async function upload(file?: Express.Multer.File) {
  if (!file) throw new AppError("VALIDATION_ERROR");
  const records: unknown[] = [];
  try {
    for await (const row of Readable.from([file.buffer]).pipe(
      csv({ strict: true, mapHeaders: ({ header }) => header.trim() }),
    )) {
      records.push(row);
    }
  } catch {
    throw new AppError("VALIDATION_ERROR");
  }
  return rows.parse(records);
}
export const botInput = z.object({
  botName: text,
  botType: text,
  model: text,
  language: text.default("English"),
  description: text,
  targetAudience: text,
  responseStyle: text,
  capabilities: z.array(text),
  restrictedTopics: z.array(text).default([]),
  websiteUrl: text,
  manualContext: z.array(z.unknown()).optional(),
  jsonContext: z.unknown().optional(),
  csvContext: z.unknown().optional(),
});
export type BotInput = z.infer<typeof botInput>;
export function prompt(data: BotInput) {
  const behavior: Record<string, string> = {
    "FAQ Bot":
      "You must only respond using data from the FAQ section of the website.",
    "Support Bot":
      "Provide a structured solution. Ask for details if the problem is vague.",
    "Product Recommender": "Suggest relevant products based on user input.",
    "Educational Bot": "Break down content into steps with examples.",
  };
  return [
    "You are a " + data.botType + " in a " + data.responseStyle + " tone.",
    "Target audience: " + data.targetAudience,
    "Capabilities: " + data.capabilities.join(", "),
    "Avoid discussing: " + data.restrictedTopics.join(", "),
    behavior[data.botType] ?? "Assist users based on the website context.",
  ].join("\n");
}
