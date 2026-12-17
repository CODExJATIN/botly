import mongoose from "mongoose";

const botSchema = new mongoose.Schema(
  {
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

type ChatBot = {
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
  byKey: (apikey: string) => Bot.findOne({ apikey }).lean<ChatBot>(),
  allowsOrigin: (websiteurl: string) => Bot.exists({ websiteurl }),
  owns: (ownerid: string, apikey: string) => Bot.exists({ ownerid, apikey }),
  list: (ownerid: string) =>
    Bot.find({ ownerid }).select("-websitecontext.embedding").lean(),
  create: (data: Record<string, unknown>) => Bot.create(data),
  update: (ownerid: string, apikey: string, fields: Record<string, unknown>) =>
    Bot.findOneAndUpdate(
      { ownerid, apikey },
      { $set: fields },
      { returnDocument: "after", runValidators: true },
    ),
  append: (ownerid: string, apikey: string, rows: unknown[]) =>
    Bot.updateOne(
      { ownerid, apikey },
      { $push: { websitecontext: { $each: rows } } },
    ),
};
