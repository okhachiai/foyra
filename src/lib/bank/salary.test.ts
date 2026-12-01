import { describe, expect, it } from "vitest";
import { planCycles, type Salary } from "./salary";

const s = (account: string, date: string, amount = 200000): Salary => ({ account, date, amount, label: account });

describe("planCycles", () => {
  it("aucun salaire → aucun cycle", () => expect(planCycles([])).toEqual([]));
  it("deux comptes le même jour → un cycle", () => {
    const c = planCycles([s("A", "2026-11-05"), s("B", "2026-11-05")]);
    expect(c.map((x) => [x.start, x.end, x.salaries.length])).toEqual([["2026-11-05", "2026-12-04", 2]]);
  });
  it("le second salaire, plus tard dans le cycle, s'y ajoute", () => {
    const c = planCycles([s("A", "2026-11-05"), s("B", "2026-11-10")]);
    expect(c.map((x) => [x.start, x.salaries.map((y) => y.account)])).toEqual([["2026-11-05", ["A", "B"]]]);
  });
  it("le même compte le mois suivant ouvre un cycle et ferme le précédent la veille", () => {
    const c = planCycles([s("A", "2026-11-05"), s("B", "2026-11-10"), s("A", "2026-12-03"), s("B", "2026-12-08")]);
    expect(c.map((x) => [x.start, x.end, x.salaries.map((y) => y.account)])).toEqual([
      ["2026-11-05", "2026-12-02", ["A", "B"]],
      ["2026-12-03", "2027-01-02", ["A", "B"]],
    ]);
  });
  it("fin de mois : le 31 janvier ferme le 27 février", () => {
    expect(planCycles([s("A", "2026-01-31")])[0].end).toBe("2026-02-27");
  });
  it("l'ordre d'entrée n'a pas d'importance", () => {
    expect(planCycles([s("B", "2026-11-10"), s("A", "2026-11-05")])).toEqual(planCycles([s("A", "2026-11-05"), s("B", "2026-11-10")]));
  });
});
