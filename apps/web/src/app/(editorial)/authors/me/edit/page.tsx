import { redirect } from "next/navigation";
export default function EditRedirect() {
  redirect("/authors/me/profile");
}
