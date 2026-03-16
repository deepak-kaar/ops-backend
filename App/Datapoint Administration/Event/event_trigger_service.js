import { connectToMongoDB } from "../../../config/connection.js";
import { createEventLog } from "./event_log.js";
import dotenv from "dotenv";
dotenv.config();

/**
 * Flag-Event Trigger Service
 *
 * Background scheduler that evaluates flag conditions for all events
 * and manages event lifecycle (start → ongoing → end).
 *
 * Actions per phase:
 * - Monitor: creates a log entry in event_logs collection
 * - Send Notification: fetches template, injects flag.message, dispatches
 * - Trigger Workflow: calls the activity engine run endpoint
 */

const DEFAULT_INTERVAL_MS = 30000; // 30 seconds

/**
 * Operator map for condition evaluation (mirrors flag.js logic)
 */
const operatorMap = {
  greaterThan: (a, b) => a > b,
  lessThan: (a, b) => a < b,
  greaterThanOrEqual: (a, b) => a >= b,
  lessThanOrEqual: (a, b) => a <= b,
  equalTo: (a, b) => a === b,
  notEqualTo: (a, b) => a !== b,
};

/**
 * Perform boolean operation on array of [bool, operator, bool, operator, ...]
 */
function performBooleanOperation(arr) {
  let result;
  let currentOperation = null;
  for (let i = 0; i < arr.length; i++) {
    const currentValue = arr[i];
    if (currentValue === "") continue;
    if (currentValue === true || currentValue === false) {
      if (result === undefined) {
        result = currentValue;
      } else {
        if (currentOperation === "OR") {
          result = result || currentValue;
        } else if (currentOperation === "AND") {
          result = result && currentValue;
        }
      }
    } else if (currentValue === "OR" || currentValue === "AND") {
      currentOperation = currentValue;
    }
  }
  return result;
}

/**
 * Evaluate a flag's conditions against current sensor values.
 * Returns { result: boolean, variableMap: object }
 */
async function evaluateFlag(db, flag) {
  const attributeCollectionName = process.env.ATTRIBUTE_COLLECTION;
  const sensorCollectionName = process.env.SENSOR_COLLECTION;

  const variableMap = {};

  // Resolve variable values from sensors
  for (const variable of flag.flagVariables || []) {
    try {
      const attribute = await db
        .collection(attributeCollectionName)
        .findOne({ attributeId: variable.attribute });

      if (!attribute || !attribute.sensorDetails) {
        console.warn(`Attribute/sensor not found for variable: ${variable.variableName}`);
        variableMap[variable.variableName] = null;
        continue;
      }

      const sensorId = attribute.sensorDetails.sensorId;
      const sensorDocument = await db
        .collection(sensorCollectionName)
        .findOne({ sensorId: sensorId });

      if (sensorDocument) {
        variableMap[variable.variableName] = parseInt(sensorDocument.currentValue);
      } else {
        variableMap[variable.variableName] = null;
      }
    } catch (err) {
      console.error(`Error resolving variable ${variable.variableName}:`, err);
      variableMap[variable.variableName] = null;
    }
  }

  // Evaluate conditions
  function validateCondition(condition, varMap) {
    const { variable, operator, valueType, valueOrVariable } = condition;
    let thresholdValue = valueOrVariable;

    if (valueType === "variable") {
      thresholdValue = varMap[valueOrVariable];
    }

    const comparisonValue = varMap[variable];
    if (comparisonValue === undefined || comparisonValue === null) {
      return false;
    }
    return operatorMap[operator]?.(comparisonValue, thresholdValue) ?? false;
  }

  function evaluateConditions(conditions) {
    if (!conditions || conditions.length === 0) return true;
    let result = [];
    for (let i = 0; i < conditions.length; i++) {
      const isConditionMet = validateCondition(conditions[i], variableMap);
      result.push(isConditionMet, conditions[i].conditionalOperator);
    }
    return performBooleanOperation(result);
  }

  function evaluateExpression(expression) {
    return evaluateConditions(expression.conditions);
  }

  const expressionResultArray = [];
  for (let i = 0; i < (flag.flagExpressions || []).length; i++) {
    const expression = flag.flagExpressions[i];
    const expressionResult = evaluateExpression(expression);
    expressionResultArray.push(expressionResult, expression.expressionOperator);
  }

  const flagResult = performBooleanOperation(expressionResultArray);
  return { result: !!flagResult, variableMap };
}

/**
 * Execute actions for a given event phase.
 */
async function executePhaseActions(db, event, flag, phase, phaseTasks, variableMap) {
  const tasks = Array.isArray(phaseTasks) ? phaseTasks : [];

  for (const task of tasks) {
    const actionType = task.activityType;
    try {
      switch (actionType) {
        case "Monitoring":
          await handleMonitorAction(db, event, flag, phase, variableMap);
          break;
        case "Notification":
          await handleSendNotificationAction(db, event, flag, phase, task);
          break;
        case "Workflow":
          await handleTriggerWorkflowAction(db, event, flag, phase, task);
          break;
        default:
          console.warn(`Unknown action type: ${actionType}`);
      }
    } catch (err) {
      console.error(`Error executing ${actionType} for event ${event.eventId}, phase ${phase}:`, err);
    }
  }
}

/**
 * Monitor action: create a log entry.
 */
async function handleMonitorAction(db, event, flag, phase, variableMap) {
  await createEventLog(db, {
    eventId: event.eventId,
    flagId: event.flagID,
    phase,
    actionType: "Monitor",
    attributeValues: variableMap,
    message: `[Monitor] Event "${event.eventName}" - Phase: ${phase} - Flag: ${flag.flagName}`,
  });
  console.log(`[Monitor] Logged event "${event.eventName}" phase: ${phase}`);
}

/**
 * Send Notification action: fetch template, inject flag.message, dispatch.
 */
async function handleSendNotificationAction(db, event, flag, phase, task) {
  const notificationCollectionName = process.env.NOTIFICATION_COLLECTION;

  if (!task.templateId) {
    console.warn(`No notification template configured for event "${event.eventName}" phase: ${phase}`);
    return;
  }

  // Fetch the template
  const template = await db
    .collection(notificationCollectionName)
    .findOne({ notificationId: task.templateId });

  if (!template) {
    console.error(`Notification template not found: ${task.templateId}`);
    return;
  }

  // Clone template in-memory and inject flag message
  const notificationPayload = {
    ...template,
    notificationBody: flag.flagDesc || template.notificationBody || "",
    _injectedFlagMessage: true,
    _eventId: event.eventId,
    _phase: phase,
    _sentAt: new Date(),
  };

  // Log the dispatched notification (in a real system, this would call an email/push service)
  await createEventLog(db, {
    eventId: event.eventId,
    flagId: event.flagID,
    phase,
    actionType: "Send Notification",
    attributeValues: { templateId: task.templateId, roleId: task.roleId },
    message: `[Notification] Sent "${template.notificationName}" for event "${event.eventName}" phase: ${phase}. Body: ${notificationPayload.notificationBody}`,
  });

  console.log(`[Notification] Dispatched template "${template.notificationName}" for event "${event.eventName}" phase: ${phase}`);
}

/**
 * Trigger Workflow action: call activity engine.
 */
async function handleTriggerWorkflowAction(db, event, flag, phase, task) {
  if (!task.templateId) {
    console.warn(`No workflow configured for event "${event.eventName}" phase: ${phase}`);
    return;
  }

  // Log the workflow trigger (in a real system, this would call the activity engine API)
  await createEventLog(db, {
    eventId: event.eventId,
    flagId: event.flagID,
    phase,
    actionType: "Trigger Workflow",
    attributeValues: { workflowId: task.templateId, roleId: task.roleId },
    message: `[Workflow] Triggered workflow "${task.templateId}" for event "${event.eventName}" phase: ${phase}`,
  });

  console.log(`[Workflow] Triggered workflow "${phaseConfig.workflowId}" for event "${event.eventName}" phase: ${phase}`);
}

/**
 * Main evaluation loop: process all events.
 */
async function processAllEvents() {
  try {
    const db = await connectToMongoDB();
    const eventCollectionName = process.env.EVENT_COLLECTION;
    const flagCollectionName = process.env.FLAG_COLLECTION;

    // Fetch all events
    const events = await db.collection(eventCollectionName).find().toArray();

    if (!events || events.length === 0) return;

    // Fetch all referenced flags
    const flagIds = [...new Set(events.map((e) => e.flagID).filter(Boolean))];
    if (flagIds.length === 0) return;

    const flags = await db
      .collection(flagCollectionName)
      .find({ flagId: { $in: flagIds } })
      .toArray();
    const flagMap = {};
    flags.forEach((f) => { flagMap[f.flagId] = f; });

    // Process each event
    for (const event of events) {
      try {
        const flag = flagMap[event.flagID];
        if (!flag) {
          console.warn(`Flag not found for event "${event.eventName}" (flagID: ${event.flagID})`);
          continue;
        }

        // Evaluate the flag
        const { result: flagIsTrue, variableMap } = await evaluateFlag(db, flag);

        if (flagIsTrue && !event.isActive) {
          // Flag just became true → Event Start
          console.log(`[Event Start] "${event.eventName}" - flag "${flag.flagName}" became active`);
          await db.collection(eventCollectionName).updateOne(
            { eventId: event.eventId },
            { $set: { isActive: true } }
          );
          await executePhaseActions(db, event, flag, "eventStart", event.eventStart, variableMap);

        } else if (flagIsTrue && event.isActive) {
          // Flag is still true → Event Ongoing
          console.log(`[Event Ongoing] "${event.eventName}" - flag "${flag.flagName}" still active`);
          await executePhaseActions(db, event, flag, "eventOngoing", event.eventOngoing, variableMap);

        } else if (!flagIsTrue && event.isActive) {
          // Flag became false → Event End
          console.log(`[Event End] "${event.eventName}" - flag "${flag.flagName}" became inactive`);
          await db.collection(eventCollectionName).updateOne(
            { eventId: event.eventId },
            { $set: { isActive: false } }
          );
          await executePhaseActions(db, event, flag, "eventEnd", event.eventEnd, variableMap);
        }
        // If !flagIsTrue && !event.isActive → no action needed
      } catch (err) {
        console.error(`Error processing event "${event.eventName}":`, err);
        // Continue with next event — do not crash the service
      }
    }
  } catch (err) {
    console.error("Error in event trigger service loop:", err);
  }
}

/**
 * Start the trigger service with interval-based polling.
 */
let triggerInterval = null;

function startTriggerService(intervalMs = DEFAULT_INTERVAL_MS) {
  if (triggerInterval) {
    console.warn("Trigger service is already running");
    return;
  }

  console.log(`[Event Trigger Service] Starting with interval: ${intervalMs}ms`);

  // Run once immediately
  processAllEvents();

  // Then run at the configured interval
  triggerInterval = setInterval(() => {
    processAllEvents();
  }, intervalMs);
}

function stopTriggerService() {
  if (triggerInterval) {
    clearInterval(triggerInterval);
    triggerInterval = null;
    console.log("[Event Trigger Service] Stopped");
  }
}

export { startTriggerService, stopTriggerService, processAllEvents };
