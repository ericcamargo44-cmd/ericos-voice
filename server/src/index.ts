import "dotenv/config";

import cors from "cors";
import express, { type Request, type Response } from "express";

const app = express();

const port = Number(process.env.SERVER_PORT ?? 3001);
const clientOrigin =
  process.env.CLIENT_ORIGIN ?? "http://localhost:5173";

app.use(
  cors({
    origin: clientOrigin,
  }),
);

app.use(express.json());

app.get("/health", (_request: Request, response: Response) => {
  response.status(200).json({
    status: "ok",
    service: "ericos-voice-server",
    timestamp: new Date().toISOString(),
  });
});

app.listen(port, () => {
  console.log(`EricOS server running at http://localhost:${port}`);
});