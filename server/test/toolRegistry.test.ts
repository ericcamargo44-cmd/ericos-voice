import assert from "node:assert/strict";
import test from "node:test";

import {
  getRegisteredTool,
  listRegisteredTools,
} from "../src/tools/registry.js";

const expectedMetadata = {
  get_today_context: "read",
  get_active_projects: "read",
  save_workout: "write",
  get_recent_workouts: "read",
  create_project: "write",
  get_recent_projects: "read",
  run_deep_analysis: "read",
  get_recent_analyses: "read",
  get_analysis: "read",
} as const;

test("registered tools expose stable access metadata", () => {
  const listedTools = listRegisteredTools();

  assert.equal(
    new Set(
      listedTools.map((tool) => tool.name),
    ).size,
    listedTools.length,
  );
  assert.deepEqual(
    listedTools
      .map((tool) => tool.name)
      .sort(),
    Object.keys(expectedMetadata).sort(),
  );

  for (
    const [name, access] of
      Object.entries(expectedMetadata)
  ) {
    const definition = getRegisteredTool(name);

    assert.ok(definition);
    assert.equal(definition.name, name);
    assert.equal(definition.access, access);
    assert.equal(
      definition.approvalRequired,
      false,
    );
    assert.ok(definition.description.length > 0);
  }
});

test("workout and project write schemas validate safe fixtures", () => {
  const workout = getRegisteredTool(
    "save_workout",
  );
  const project = getRegisteredTool(
    "create_project",
  );

  assert.ok(workout);
  assert.ok(project);

  assert.equal(
    workout.inputSchema.safeParse({
      workoutType: "push",
      exercises: [
        {
          name: "Fixture press",
          sets: 3,
          reps: "8-10",
        },
      ],
      summary: "Deterministic workout fixture.",
    }).success,
    true,
  );
  assert.equal(
    workout.inputSchema.safeParse({
      workoutType: "push",
    }).success,
    false,
  );

  assert.equal(
    project.inputSchema.safeParse({
      name: "Fixture project",
      objective: "Validate the project schema.",
      nextAction: "Run the schema test.",
      operationId: "fixture-operation-002",
    }).success,
    true,
  );
  assert.equal(
    project.inputSchema.safeParse({
      name: "Incomplete fixture",
      objective: "Missing the next action.",
    }).success,
    false,
  );
});

test("recent-record schemas enforce their limit", () => {
  const recentWorkouts = getRegisteredTool(
    "get_recent_workouts",
  );
  const activeProjects = getRegisteredTool(
    "get_active_projects",
  );

  assert.ok(recentWorkouts);
  assert.ok(activeProjects);

  assert.equal(
    recentWorkouts.inputSchema.safeParse({
      limit: 5,
    }).success,
    true,
  );
  assert.equal(
    recentWorkouts.inputSchema.safeParse({
      limit: 101,
    }).success,
    false,
  );
  assert.equal(
    activeProjects.inputSchema.safeParse({
      limit: 0,
    }).success,
    false,
  );
});

test("deep analysis schema uses approved Child 2 routing values", () => {
  const analysis = getRegisteredTool("run_deep_analysis");

  assert.ok(analysis);
  assert.equal(analysis.inputSchema.safeParse({
    request: "Analyze the deterministic fixture workouts.",
    analysisType: "analysis",
    domains: ["workouts"],
    webMode: "off",
    operationId: "fixture-analysis-operation",
  }).success, true);
  assert.equal(analysis.inputSchema.safeParse({
    request: "Analyze the deterministic fixture workouts.",
    analysisType: "analysis",
    domains: ["workouts"],
    webMode: "sometimes",
    operationId: "fixture-analysis-operation",
  }).success, false);
});
