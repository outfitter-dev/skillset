import { describe, expect, test } from "bun:test";

import { planSourceRefactor } from "../source-refactor";
import { WHEEL_BODY, skill, workshop } from "./source-refactor-fixture";

const BENCH = ".skillset/plugins/bench";
const ROAD = ".skillset/plugins/road";
const COMPANION = `${BENCH}/skills/true-wheel/references/spoke-tension.md`;
const files = {
  [COMPANION]: "# Spoke tension\n\nTorque: @{{plugin:references/torque.txt}}.\n",
  [`${BENCH}/shared/references/torque.txt`]: "5 Nm\n",
  [`${BENCH}/skills/lace-rim/SKILL.md`]: skill("lace-rim", "Lace a rim.", "# Lace a rim\n\nLace."),
  [`${BENCH}/skills/true-wheel/SKILL.md`]: skill("true-wheel", "True a wobbling wheel.", WHEEL_BODY),
  [`${BENCH}/skillset.yaml`]: "skillset:\n  name: bench\n  description: Bench work.\n",
  [`${ROAD}/shared/references/torque.txt`]: "40 Nm\n",
  [`${ROAD}/skills/tune-gears/SKILL.md`]: skill("tune-gears", "Index the rear derailleur.", "# Tune gears\n\nTurn."),
  [`${ROAD}/skillset.yaml`]: "skillset:\n  name: road\n  description: Road repairs.\n",
  "skillset.yaml": "skillset:\n  name: workshop\ncompile:\n  targets: [claude]\n",
};

describe("source refactor plugin-scoped references", () => {
  test("a companion that names a file of its plugin is refused when it moves to another plugin, where the same name is another file", async () => {
    const root = await workshop(files, {});
    const across = await planSourceRefactor({ from: `${BENCH}/skills/true-wheel`, operation: "fold", rootPath: root, to: `${ROAD}/skills/tune-gears/references/true-wheel.md` });
    expect(across.refusals.filter(({ code }) => code === "plugin-reference")).toEqual([{
      code: "plugin-reference",
      message: `${COMPANION} names plugin:references/torque.txt, which is read from plugin bench today and would be read from plugin road after the move; inline the text or use a shared: file first`,
    }]);
    expect(across.state).toBe("refused");
  });

  test("the same companion moves inside its plugin without a refusal", async () => {
    const root = await workshop(files, {});
    const within = await planSourceRefactor({ from: `${BENCH}/skills/true-wheel`, operation: "fold", rootPath: root, to: `${BENCH}/skills/lace-rim/references/true-wheel.md` });
    expect(within.refusals).toEqual([]);
  });
});
