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
  start_workout_session: "write",
  add_workout_exercise: "write",
  log_workout_set: "write",
  correct_workout_set: "write",
  skip_workout_set: "write",
  get_current_workout: "read",
  get_previous_exercise_performance: "read",
  get_normalized_workout_history: "read",
  complete_workout_session: "write",
  cancel_workout_session: "write",
  create_workout_template: "write",
  update_workout_template: "write",
  add_template_exercise: "write",
  update_template_exercise: "write",
  remove_template_exercise: "write",
  reorder_template_exercises: "write",
  list_workout_templates: "read",
  get_workout_template: "read",
  archive_workout_template: "write",
  start_workout_from_template: "write",
  set_template_progression_policy: "write",
  evaluate_template_progression: "read",
  evaluate_workout_template_progression: "read",
  apply_template_progression: "write",
  update_workout_recovery_checkin: "write",
  evaluate_workout_readiness: "read",
  evaluate_recovery_aware_progression: "read",
  parse_workout_import: "read",
  confirm_workout_import: "write",
  run_deep_analysis: "read",
  run_fitness_coach_analysis: "read",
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
      name === "confirm_workout_import",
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

test("normalized fitness schemas stay strict and operation based", () => {
  const start = getRegisteredTool("start_workout_session");
  const logSet = getRegisteredTool("log_workout_set");
  const correctSet = getRegisteredTool("correct_workout_set");

  assert.ok(start);
  assert.ok(logSet);
  assert.ok(correctSet);
  assert.equal(start.inputSchema.safeParse({
    operationId: "registry-fitness-start",
    workoutType: "push",
  }).success, true);
  assert.equal(logSet.inputSchema.safeParse({
    operationId: "registry-fitness-set",
    exerciseName: "Fixture press",
    reps: 9,
    weight: 70,
  }).success, true);
  assert.equal(logSet.inputSchema.safeParse({
    operationId: "registry-fitness-set-empty",
  }).success, false);
  assert.equal(correctSet.inputSchema.safeParse({
    operationId: "registry-fitness-correction-empty",
  }).success, false);
});

test("workout import schemas separate preview from explicit confirmation", () => {
  const parseImport = getRegisteredTool("parse_workout_import");
  const confirmImport = getRegisteredTool("confirm_workout_import");

  assert.ok(parseImport);
  assert.ok(confirmImport);
  assert.equal(parseImport.inputSchema.safeParse({
    rawNote: "Push\nFixture press\n70x9",
  }).success, true);
  assert.equal(parseImport.inputSchema.safeParse({
    rawNote: "Push\nFixture press\n70x9",
    model: "not-allowed",
  }).success, false);
  assert.equal(confirmImport.inputSchema.safeParse({
    rawNote: "Push\nFixture press\n70x9",
    operationId: "fixture-workout-import",
    confirmUnmatchedExercises: true,
  }).success, true);
  assert.equal(confirmImport.inputSchema.safeParse({
    rawNote: "Push\nFixture press\n70x9",
    operationId: "fixture-workout-import",
    preview: { arbitrary: "client data" },
  }).success, false);
});

test("workout template schemas are strict operation-based local contracts", () => {
  const createTemplate = getRegisteredTool("create_workout_template");
  const addExercise = getRegisteredTool("add_template_exercise");
  const startTemplate = getRegisteredTool("start_workout_from_template");

  assert.ok(createTemplate);
  assert.ok(addExercise);
  assert.ok(startTemplate);
  assert.equal(createTemplate.inputSchema.safeParse({
    operationId: "registry-template-create",
    name: "Fixture Push",
    workoutType: "push",
  }).success, true);
  assert.equal(addExercise.inputSchema.safeParse({
    operationId: "registry-template-exercise",
    templateName: "Fixture Push",
    exerciseName: "Fixture Press",
    plannedTarget: {
      setType: "working",
      sets: 3,
      repsMin: 8,
      repsMax: 10,
      weight: 70,
      weightUnit: "lb",
    },
  }).success, true);
  assert.equal(addExercise.inputSchema.safeParse({
    operationId: "registry-template-progression",
    templateName: "Fixture Push",
    exerciseName: "Fixture Press",
    plannedTarget: {
      sets: 3,
      progression: "add weight next week",
    },
  }).success, false);
  assert.equal(startTemplate.inputSchema.safeParse({
    operationId: "registry-template-start",
    templateName: "Fixture Push",
    model: "not-allowed",
  }).success, false);
});

test("progression schemas separate read-only evaluation from explicit apply", () => {
  const setPolicy = getRegisteredTool("set_template_progression_policy");
  const evaluate = getRegisteredTool("evaluate_template_progression");
  const evaluateWhole = getRegisteredTool(
    "evaluate_workout_template_progression",
  );
  const apply = getRegisteredTool("apply_template_progression");

  assert.ok(setPolicy);
  assert.ok(evaluate);
  assert.ok(evaluateWhole);
  assert.ok(apply);
  assert.equal(setPolicy.inputSchema.safeParse({
    operationId: "registry-progression-policy",
    templateName: "Fixture Push",
    exerciseName: "Fixture Press",
    progressionPolicy: {
      strategy: "double_progression",
      loadIncrement: 5,
    },
  }).success, true);
  assert.equal(setPolicy.inputSchema.safeParse({
    operationId: "registry-progression-policy-invalid",
    templateName: "Fixture Push",
    exerciseName: "Fixture Press",
    progressionPolicy: {
      strategy: "double_progression",
      loadIncrement: 5,
      instruction: "increase when easy",
    },
  }).success, false);
  assert.equal(evaluate.inputSchema.safeParse({
    templateName: "Fixture Push",
    exerciseName: "Fixture Press",
  }).success, true);
  assert.equal(evaluate.inputSchema.safeParse({
    templateName: "Fixture Push",
    exerciseName: "Fixture Press",
    operationId: "reads-do-not-reserve-operations",
  }).success, false);
  assert.equal(evaluateWhole.inputSchema.safeParse({
    templateName: "Fixture Push",
    limit: 51,
  }).success, false);
  assert.equal(apply.inputSchema.safeParse({
    operationId: "registry-progression-apply",
    templateName: "Fixture Push",
    exerciseName: "Fixture Press",
    expectedRecommendation: {
      decision: "HOLD",
    },
  }).success, false);
});

test("recovery schemas require explicit bounded signals and keep reads local", () => {
  const update = getRegisteredTool("update_workout_recovery_checkin");
  const evaluate = getRegisteredTool("evaluate_workout_readiness");
  const overlay = getRegisteredTool("evaluate_recovery_aware_progression");

  assert.ok(update);
  assert.ok(evaluate);
  assert.ok(overlay);
  assert.equal(update.inputSchema.safeParse({
    operationId: "registry-recovery-update",
    readiness: 7,
    energyBefore: 6,
    sleepQuality: 5,
    sorenessLevel: 3,
    painLevel: 0,
  }).success, true);
  assert.equal(update.inputSchema.safeParse({
    operationId: "registry-recovery-empty",
  }).success, false);
  assert.equal(update.inputSchema.safeParse({
    operationId: "registry-recovery-unknown",
    readiness: 7,
    diagnosis: "not-allowed",
  }).success, false);
  assert.equal(evaluate.inputSchema.safeParse({}).success, true);
  assert.equal(evaluate.inputSchema.safeParse({
    operationId: "reads-have-no-operation-id",
  }).success, false);
  assert.equal(overlay.inputSchema.safeParse({
    templateName: "Fixture Push",
    exerciseName: "Fixture Press",
  }).success, true);
  assert.equal(overlay.inputSchema.safeParse({
    templateName: "Fixture Push",
    exerciseName: "Fixture Press",
    recoveryScore: 73.4,
  }).success, false);
});
