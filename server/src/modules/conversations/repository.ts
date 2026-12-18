import { Dashboard } from "../dashboard/repository.js";
type Conversation = { apikey: string; conversationHash: string };
type Turn = {
  message: string;
  reply: string;
  embedding: number[];
  model: string;
  elapsed: number;
};
export function recent(filter: Conversation) {
  return Dashboard.findOne({ ...filter, conversationMigrated: { $ne: true } })
    .select({ chathistory: { $slice: -6 } })
    .lean<{ chathistory: { sender: string; content: string }[] }>();
}
export function record(filter: Conversation, turn: Turn) {
  return Dashboard.updateOne(
    filter,
    {
      $push: {
        requesttimestamps: new Date(),
        responsetime: { model: turn.model, time: turn.elapsed },
        chathistory: {
          $each: [
            {
              sender: "user",
              content: turn.message,
              embedding: [turn.embedding],
            },
            { sender: "bot", content: turn.reply },
          ],
        },
      },
    },
    { upsert: true },
  );
}
