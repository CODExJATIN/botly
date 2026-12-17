import { signingKey } from "./routes/auth.js";
import { User } from "./models/user.models.js";
import dotenv from "dotenv"
dotenv.config({
  path:"src/.env"
})
import app from "./app.js"
import connectDB from "./db/dbConnection.js"
import { fetchDomains } from "./app.js"


const PORT =process.env.PORT  || 8001



const startServer = async () => {
  try {
    signingKey();
    await connectDB();
    await User.init();
    console.log("Database connected");

    await fetchDomains();
    console.log("Customer domains fetched");
  
    app.listen(PORT, process.env.HOST || "0.0.0.0", () => {
      console.log(`Server is listening at port: ${PORT}`);

    });
  } catch (error) {
    console.error("Server initialization error:", error);
    process.exit(1); 
  }
};

startServer();