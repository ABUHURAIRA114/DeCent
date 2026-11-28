import express from "express";
import coordinatorApp from "./coordinator/src/server.js";

const app = express();
app.use(coordinatorApp);

export default app;
