import { vendors, type Vendor } from "../delivery/settings.js";
import type { BotSearchState } from "../hybrid/contracts.js";
import { AppError } from "../../shared/errors.js";
import mongoose from "mongoose";

const botSchema = new mongoose.Schema(
  {
    deliveryStream: Boolean,
    deliverySecondary: { type: String, enum: vendors },
    deliveryAudit: { type: String, select: false },
    deliveryFallback: { type: String, enum: vendors },
    deliveryCache: Boolean,
    deliveryFaqs: { type: [String], default: undefined },
    memoryMode: { type: String, enum: ["off", "shadow", "pilot"] },
    memoryProvider: { type: Boolean },
    groundingMode: { type: String, enum: ["off", "shadow", "pilot"] },
    hybridActive: String,
    hybridPrevious: String,
    hybridShadow: String,
    hybridRollout: { type: String, enum: ["pilot", "expanded"] },
    ingestionVersion: { type: Number, default: 0 },
    ingestionSequence: { type: Number, default: 0 },
    ingestionEpoch: { type: Number, default: 0 },
    ingestionJob: String,
    ingestionDeleted: { type: [String], default: [] },
    configVersion: { type: Number, default: 0 },
    knowledgeVersion: { type: Number, default: 0 },
    verifiedIndex: String,
    ownerid: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    apikey: {
      type: String,
      required: true,
      trim: true,
      unique: true,
    },
    botname: {
      type: String,
      required: true,
      trim: true,
    },
    bottype: {
      type: String,
      required: true,
      trim: true,
    },
    model: {
      type: String,
      required: true,
      trim: true,
    },
    language: {
      type: String,
      default: "English",
      trim: true,
    },
    description: {
      type: String,
      required: true,
      trim: true,
    },
    targetaudience: {
      type: String,
      required: true,
      trim: true,
    },
    responsestyle: {
      type: String,
      required: true,
      trim: true,
    },
    capabilities: {
      type: [String],
      required: true,
    },
    restrictedtopics: {
      type: [String],
      default: [],
    },
    websitecontext: [
      {
        input: { type: String, required: true, trim: true },
        output: { type: String, required: true, trim: true },
        embedding: {
          type: [[Number]],
        },
      },
    ],
    websiteurl: {
      type: String,
      required: true,
      trim: true,
    },
    prompt: {
      type: String,
      required: true,
      default: "",
    },
  },
  { timestamps: true },
);

export const Bot = mongoose.model("Bot", botSchema);

export type ChatBot = BotSearchState & {
  deliveryStream?: boolean;
  deliverySecondary?: Vendor;
  deliveryFallback?: Vendor;
  deliveryCache?: boolean;
  deliveryFaqs?: string[];
  memoryMode?: "off" | "shadow" | "pilot";
  memoryProvider?: boolean;
  groundingMode?: "off" | "shadow" | "pilot";
  restrictedtopics?: string[];
  language?: string;
  ingestionVersion?: number;
  ingestionDeleted?: string[];
  configVersion?: number;
  knowledgeVersion?: number;
  verifiedIndex?: string;
  _id: mongoose.Types.ObjectId;
  ownerid: mongoose.Types.ObjectId;
  model: string;
  prompt: string;
  websitecontext: {
    _id?: mongoose.Types.ObjectId;
    input: string;
    output: string;
    embedding: number[][];
  }[];
};
export const bots = {
  byKey: (apikey: string, cached = false) =>
    Bot.findOne({ apikey })
      .select(cached ? "-model" : "")
      .lean<ChatBot>(),
  model: async (apikey: string, bot: ChatBot) => {
    const match = await Bot.findOne({
      _id: bot._id,
      ownerid: bot.ownerid,
      apikey,
      configVersion: bot.configVersion ?? { $exists: false },
    })
      .select("model")
      .lean();
    if (!match) throw new AppError("BOT_NOT_FOUND");
    return match.model;
  },
  allowsOrigin: (websiteurl: string) => Bot.exists({ websiteurl }),
  owns: (ownerid: string, apikey: string) => Bot.exists({ ownerid, apikey }),
  list: (ownerid: string) =>
    Bot.find({ ownerid }).select("-websitecontext.embedding").lean(),
  create: (data: Record<string, unknown>) => Bot.create(data),
  update: (ownerid: string, apikey: string, fields: Record<string, unknown>) =>
    Bot.findOneAndUpdate(
      { ownerid, apikey },
      { $set: fields, $inc: { configVersion: 1 } },
      { returnDocument: "after", runValidators: true },
    ),
  append: (ownerid: string, apikey: string, rows: unknown[]) =>
    Bot.updateOne(
      { ownerid, apikey },
      {
        $inc: { knowledgeVersion: 1, ingestionEpoch: 1 },
        $unset: { verifiedIndex: 1 },
        $push: { websitecontext: { $each: rows } },
      },
    ),
};
