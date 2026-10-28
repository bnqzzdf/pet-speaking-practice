import { test } from "node:test";
import assert from "node:assert/strict";
import { Service } from "../apps/local-server/service.ts";
import { ProviderSettingsStore } from "../apps/local-server/provider-settings.ts";

test("Part 2 timing defaults, overrides and persistence", () => {
  const service = new Service(
    ":memory:",
    new ProviderSettingsStore(".local", {}, false),
  );
  try {
    const single = service.create("SET-00", "test", "single", 2, "A");
    assert.equal(single.state.part2Seconds, 180);
    assert.equal(service.read(single.state.id).part2Seconds, 180);
    assert.equal(
      service.create("SET-00", "test", "full", 1, "A").state.part2Seconds,
      60,
    );
    for (const seconds of [60, 120, 180]) {
      const created = service.create(
        "SET-00",
        "test",
        "single",
        2,
        "A",
        false,
        {},
        seconds,
      );
      assert.equal(
        service.view(service.read(created.state.id)).part2Seconds,
        seconds,
      );
    }
    for (const seconds of [0, -1, 61, 300, NaN, "180", null]) {
      assert.throws(
        () =>
          service.create(
            "SET-00",
            "test",
            "single",
            2,
            "A",
            false,
            {},
            seconds as number,
          ),
        /INVALID_SETUP/,
      );
    }
  } finally {
    service.db.close();
  }
});
