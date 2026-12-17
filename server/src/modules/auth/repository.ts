import mongoose from "mongoose";

const userSchema = new mongoose.Schema(
  {
    username: {
      type: String,
      required: true,
      unique: true,
      lowercase: true,
      trim: true,
      index: true,
    },
    passwordHash: { type: String, select: false },
    googleId: { type: String, unique: true, sparse: true },
    sessionVersion: { type: Number, default: 0 },
    email: {
      type: String,
      required: true,
      unique: true,
    },
    imageurl: {
      type: String,
    },
    occupation: {
      type: String,
      trim: true,
    },
    organizationname: {
      type: String,
      trim: true,
    },
    plantype: {
      type: String,
      enum: ["free", "premium", "enterprise"],
      default: "free",
    },
    intendedusecase: {
      type: String,
      trim: true,
    },
  },
  { timestamps: true },
);

export const User = mongoose.model("User", userSchema);

export const accounts = {
  byId: (id: string) => User.findById(id),
  byEmail: (email: string) => User.findOne({ email }).select("+passwordHash"),
  byGoogle: (googleId: string) => User.findOne({ googleId }),
  create: (data: {
    username: string;
    email: string;
    passwordHash?: string;
    googleId?: string;
  }) => User.create(data),
  revoke: (id: string, version: number) =>
    User.updateOne(
      { _id: id, sessionVersion: version },
      { $inc: { sessionVersion: 1 } },
    ),
};
