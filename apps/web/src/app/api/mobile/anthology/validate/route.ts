import { anthologyRequest } from "../../../../../server/mobile/anthology";

export function POST(request: Request) {
  return anthologyRequest(request, "validate");
}
