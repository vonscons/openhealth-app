import { createHostedAgent } from "../agent/hosted.mjs";

export default { fetch: createHostedAgent(process.env) };
