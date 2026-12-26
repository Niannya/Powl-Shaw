import { postSalonNote } from "../../../../../server/mobile/salon-notes";

export function POST(request: Request) {
  return postSalonNote(request);
}
