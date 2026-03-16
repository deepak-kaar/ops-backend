import { connectToMongoDB } from '../config/connection.js';
import { Parser } from 'expr-eval';
import { ObjectId } from 'mongodb';
import { createEventLog } from '../App/Datapoint Administration/Event/event_log.js';
import { createEvaluationLog } from '../models/evaluationLog.model.js';
import { sendFlagNotification } from './notificationDispatch.service.js';
import { upsertVariableValueCache, getCachedValuesForFlag } from '../models/variableValueCache.model.js';
import axios from 'axios';
import dotenv from 'dotenv';
dotenv.config();

export const processFlagEvaluation = async ({ flagId, variableName, attributeId }) => {
    try {
        const db = await connectToMongoDB();
        
        const attributeCollectionName = process.env.ATTRIBUTE_COLLECTION || 'Attributes';
        const sensorCollectionName = process.env.SENSOR_COLLECTION || 'Sensors';
        const flagCollectionName = process.env.FLAG_COLLECTION || 'Flags';
        const eventCol = process.env.EVENT_COLLECTION || 'events';

        // STEP 1 — Fetch Latest Value for THIS Variable using Sensor collection
        const attribute = await db.collection(attributeCollectionName).findOne({ attributeId: attributeId });
        if (!attribute || !attribute.sensorDetails) {
            console.log(`[Flag Evaluator] Attribute or sensor not found for ${variableName} (${attributeId})`);
            return;
        }
        
        const sensorId = attribute.sensorDetails.sensorId;
        const sensorDocument = await db.collection(sensorCollectionName).findOne({ sensorId: sensorId });
        
        if (!sensorDocument || sensorDocument.currentValue === undefined) {
             console.log(`[Flag Evaluator] No sensor data available yet for ${variableName} (Sensor: ${sensorId})`);
             return;
        }

        const numericValue = Number(sensorDocument.currentValue);
        const resolvedValue = isNaN(numericValue) ? sensorDocument.currentValue : numericValue;

        // STEP 2 — Update VariableValueCache for THIS Variable
        await upsertVariableValueCache(db, {
            flagId,
            variableName,
            mappingId: null, // we don't need this anymore
            latestValue: resolvedValue,
            fetchedAt: new Date(),
            attributeID: attributeId
        });

        // STEP 3 — Fetch ALL Cached Values for This Flag
        const allCachedValues = await getCachedValuesForFlag(db, flagId);
        
        const context = {};
        for (const cached of allCachedValues) {
            context[cached.variableName] = cached.latestValue;
        }

        // STEP 4 — Check All Variables Are Present
        // We need the flag's operationalCondition to parse required variables
        let flag;
        if (ObjectId.isValid(flagId)) {
            flag = await db.collection(flagCollectionName).findOne({ _id: new ObjectId(flagId) });
        } else {
            flag = await db.collection(flagCollectionName).findOne({ flagId });
        }

        if (!flag || !flag.operationalCondition) {
            console.error(`[Flag Evaluator] Flag not found or missing condition for flagId: ${flagId}`);
            return;
        }

        const parser = new Parser();
        let requiredVars = [];
        try {
            requiredVars = parser.parse(flag.operationalCondition).variables();
        } catch (err) {
            console.error(`[Flag Evaluator] Error parsing condition '${flag.operationalCondition}' on flag ${flagId}:`, err);
            return;
        }

        const missingVariables = requiredVars.filter(v => context[v] === undefined);
        const allMapped = missingVariables.length === 0;

        if (!allMapped) {
            console.warn(`[Flag Evaluator] Skipping evaluation for flag ${flagId}: waiting for variables [${missingVariables.join(', ')}] to be cached`);
            return; // Wait for other jobs to fire
        }

        // STEP 5 — Evaluate Full Operational Condition
        let conditionResult = false;
        try {
            conditionResult = parser.evaluate(flag.operationalCondition, context);
        } catch (evaluateErr) {
            console.error(`[Flag Evaluator] Execution failed for flag ${flagId} condition '${flag.operationalCondition}':`, evaluateErr);
            return;
        }

        // STEP 6 — Event State Machine
        let event = await db.collection(eventCol).findOne({ flagID: flag.flagId || flag._id.toString() });

        if (!event) {
            console.log(`[Flag Evaluator] No Event tied to flag ${flagId}. Condition result: ${conditionResult}`);
        } else {
            const isCurrentlyActive = !!event.isActive;

            if (conditionResult && !isCurrentlyActive) {
                // Case A
                await db.collection(eventCol).updateOne({ _id: event._id }, {
                    $set: { isActive: true, activeSince: new Date() }
                });
                event.isActive = true; event.activeSince = new Date();
                await executeEventPhase(event, flag, 'eventStart', context, db);

            } else if (conditionResult && isCurrentlyActive) {
                // Case B
                await executeEventPhase(event, flag, 'eventOngoing', context, db);

            } else if (!conditionResult && isCurrentlyActive) {
                // Case C
                await db.collection(eventCol).updateOne({ _id: event._id }, {
                    $set: { isActive: false, activeSince: null }
                });
                event.isActive = false; event.activeSince = null;
                await executeEventPhase(event, flag, 'eventEnd', context, db);
            }
            // Case D: conditionResult === false && isCurrentlyActive === false -> do nothing
        }

        // STEP 7 — Log Evaluation
        await createEvaluationLog(db, {
            flagId,
            variableName,
            triggerFrequency: 'cron',
            resolvedContext: context,
            conditionResult,
            missingVariables: [],
            evaluatedAt: new Date()
        });

    } catch (err) {
        // Do NOT crash the worker
        console.error(`[processFlagEvaluation] Error evaluating flagId ${flagId} on variable ${variableName}:`, err);
    }
};

async function executeEventPhase(event, flag, phase, context, db) {
    try {
        const phaseConfig = event[phase];
        if (!phaseConfig || !Array.isArray(phaseConfig.actionTypes)) return;

        for (const actionType of phaseConfig.actionTypes) {
            if (actionType === 'Monitor') {
                const logData = {
                    eventId: event._id.toString(),
                    flagId: flag._id.toString(),
                    phase,
                    actionType: 'Monitor',
                    attributeValues: context,
                    message: flag.message || flag.operationalCondition || '',
                };
                await createEventLog(db, logData);

            } else if (actionType === 'Send Notification') {
                await sendFlagNotification(flag, phaseConfig, phase, event);

            } else if (actionType === 'Trigger Workflow') {
                if (phaseConfig.workflowId) {
                    const port = process.env.PORT || 3000;
                    const workflowUrl = `http://localhost:${port}/api/workflows/${phaseConfig.workflowId}/trigger`;
                    await axios.post(workflowUrl, {
                        eventId: event._id.toString(),
                        flagId: flag._id.toString(),
                        phase,
                        context
                    }).catch(err => {
                        console.error(`Workflow trigger failed for phase ${phase}:`, err.message);
                    });
                }
            }
        }
    } catch (err) {
        console.error(`Error executing event phase ${phase}:`, err);
    }
}
