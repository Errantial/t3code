import { EnvironmentId } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { CliproxyUsageView } from "./CliproxyUsagePage";

it("shows distinct Go accounts, opens a model breakdown, and labels stale and unavailable hosts", async () => {
  await using screen = await render(
    <CliproxyUsageView
      hour12={false}
      environments={[
        {
          id: EnvironmentId.make("server1"),
          label: "server1",
          status: "answered",
          result: {
            status: "stale",
            issue: "unreachable",
            checkedAt: 100,
            earliestSample: 100,
            incomplete: true,
            accounts: [1, 2].map((keyNumber) => ({
              id: String(keyNumber),
              fingerprint: String(keyNumber),
              route: "go",
              label: null,
              keyNumber,
              keySuffix: keyNumber === 1 ? "a1b2" : "c3d4",
              quota: null,
              models: [
                {
                  model: "kimi-k2",
                  lastUsed: 100,
                  counts: { success: 1, failed: 0, input: 20, output: 12, cached: 2, reasoning: 3 },
                },
              ],
            })),
          },
        },
        {
          id: EnvironmentId.make("server2"),
          label: "server2",
          status: "answered",
          result: {
            status: "unavailable",
            issue: "unconfigured",
            checkedAt: null,
            earliestSample: null,
            incomplete: false,
            accounts: [],
          },
        },
      ]}
    />,
  );
  await expect.element(screen.getByText("Stale · showing saved usage")).toBeVisible();
  await expect.element(screen.getByText("Collection is not configured.")).toBeVisible();
  const first = screen.getByRole("button", { name: "Key 1 · …a1b2" });
  await expect.element(first).toHaveAttribute("aria-expanded", "false");
  await expect.element(screen.getByRole("button", { name: "Key 2 · …c3d4" })).toBeVisible();
  await userEvent.click(first);
  await expect.element(screen.getByText("kimi-k2")).toBeVisible();
  await userEvent.click(first);
  await expect.element(screen.getByText("kimi-k2")).not.toBeInTheDocument();
});
