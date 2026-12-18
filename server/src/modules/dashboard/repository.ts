import mongoose from "mongoose";

const dashboardSchema = new mongoose.Schema(
  {
    conversationCredentialRevoked: { type: Boolean, select: false },
    conversationSessionId: { type: String, select: false },
    conversationMigrated: { type: Boolean, select: false },
    conversationHash: { type: String, index: true, select: false },
    ipaddress: {
      type: String,
      required: false,
    },
    apikey: {
      type: String,
      ref: "Bot",
      required: true,
    },
    chathistory: [
      {
        sender: { type: String, enum: ["user", "bot"], required: true },
        content: { type: String, required: true },
        embedding: {
          type: [[Number]],
        },
        timestamp: { type: Date, default: Date.now },
      },
    ],
    reviews: {
      type: [String],
      default: [],
    },
    ratings: {
      type: [Number],
      default: [],
    },
    requesttimestamps: {
      type: [Date],
      default: [],
    },
    responsetime: [
      {
        model: { type: String },
        time: { type: Number },
      },
    ],
  },
  {
    timestamps: true,
  },
);

export const Dashboard = mongoose.model("Dashboard", dashboardSchema);

export const analytics = {
  rotate: (apikey: string, newKey: string) =>
    Dashboard.updateMany(
      { apikey },
      {
        $set: {
          apikey: newKey,
          conversationCredentialRevoked: true,
          conversationMigrated: true,
        },
      },
    ),
  first: (apikey: string) => Dashboard.findOne({ apikey }).lean(),
  samples: (apikey: string) =>
    Dashboard.find({ apikey })
      .select("ratings requesttimestamps responsetime")
      .lean(),
  questions: (apikey: string) =>
    Dashboard.find({ apikey }).select("chathistory").lean<
      {
        chathistory: {
          sender: string;
          content: string;
          embedding: number[][];
        }[];
      }[]
    >(),
  // Owner ratings are bot-wide. Never attach one to an arbitrary visitor.
  rate: (apikey: string, rating: number) =>
    Dashboard.findOneAndUpdate(
      { apikey, conversationHash: "owner-ratings" },
      { $push: { ratings: rating } },
      { upsert: true, returnDocument: "after" },
    ),
};
