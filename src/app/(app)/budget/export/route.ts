import { requireUser } from "@/lib/auth";
import { exportBudget } from "@/lib/budget-file";
import { NotFoundError } from "@/lib/ledger";

/** GET /budget/export?b=<budget id>: the whole budget period (budget, transactions, payments) as JSON, to re-import into another database. */
export async function GET(req: Request) {
  const user = await requireUser();
  const id = new URL(req.url).searchParams.get("b");
  if (!id) return new Response("Invalid budget.", { status: 400 });
  try {
    const file = await exportBudget(user.householdId, id);
    return new Response(JSON.stringify(file, null, 2), {
      headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "Content-Disposition": `attachment; filename="foyra-${file.start}_${file.end}.json"` },
    });
  } catch (e) {
    if (e instanceof NotFoundError) return new Response("Budget not found.", { status: 404 });
    throw e;
  }
}
