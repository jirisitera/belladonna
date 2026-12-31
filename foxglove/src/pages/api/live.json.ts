import { jsonRoute } from "../../server/cache";
import { loadLive } from "../../server/database";

export const prerender = false;
export const GET = jsonRoute(3, loadLive);
