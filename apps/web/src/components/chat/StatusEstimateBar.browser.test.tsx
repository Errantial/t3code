import { RunId, ThreadId, type StatusEstimateState } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import "~/index.css";
import { StatusEstimateBar } from "./StatusEstimateBar";

const details = "The suite is running; failures will be fixed next.";

const state: StatusEstimateState = {
  threadId: ThreadId.make("thread-1"),
  runId: RunId.make("run-1"),
  phase: "estimate",
  percent: 42,
  status: "Running the unit tests",
  details,
  updatedAt: DateTime.makeUnsafe("2026-12-04T10:00:00.000Z"),
  expiresAt: null,
};

const settings = { showPercent: true, showStatus: true, showDetails: true };

it("shows the estimate label, progress and status, and expands details", async () => {
  const onDisable = vi.fn();
  await using screen = await render(
    <StatusEstimateBar state={state} settings={settings} onDisable={onDisable} />,
  );

  await expect.element(screen.getByText("Estimate")).toBeVisible();
  await expect.element(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "42");
  await expect.element(screen.getByText("42%")).toBeVisible();
  await expect.element(screen.getByText("Running the unit tests")).toBeVisible();
  expect(screen.getByText(details).query()).toBeNull();

  await userEvent.click(screen.getByRole("button", { name: "Show estimate details" }));
  await expect.element(screen.getByText(details)).toBeVisible();

  await userEvent.click(screen.getByRole("button", { name: "Turn off status estimates" }));
  expect(onDisable).toHaveBeenCalledTimes(1);
});

it("omits the parts the display settings turn off", async () => {
  await using screen = await render(
    <StatusEstimateBar
      state={state}
      settings={{ showPercent: false, showStatus: false, showDetails: false }}
      onDisable={() => {}}
    />,
  );

  await expect.element(screen.getByText("Estimate")).toBeVisible();
  expect(screen.getByRole("progressbar").query()).toBeNull();
  expect(screen.getByText("Running the unit tests").query()).toBeNull();
  expect(screen.getByRole("button", { name: "Show estimate details" }).query()).toBeNull();
});

it("hides the done state once it expires", async () => {
  await using screen = await render(
    <StatusEstimateBar
      state={{
        ...state,
        phase: "done",
        percent: 100,
        status: "Done",
        details: null,
        expiresAt: DateTime.makeUnsafe("2026-12-04T09:59:59.000Z"),
      }}
      settings={settings}
      onDisable={() => {}}
    />,
  );

  await expect.element(screen.getByTestId("status-estimate-bar")).not.toBeInTheDocument();
});
