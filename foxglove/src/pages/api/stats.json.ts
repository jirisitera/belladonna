import { jsonRoute } from "../../server/cache";
import { loadStats } from "../../server/database";

export const prerender = false;
export const GET = jsonRoute(60, loadStats);
