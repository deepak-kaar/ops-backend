import cron from 'node-cron';
import { connectToMongoDB } from '../config/connection.js';
import dotenv from 'dotenv';
import { processFlagEvaluation } from './flagEvaluator.service.js';
import { parseFrequency } from '../utils/frequencyParser.util.js';
import { clearCacheForFlag } from '../models/variableValueCache.model.js';
import { ObjectId } from 'mongodb';

dotenv.config();

// Store active cron tasks
// Structure: Map<string, cron.ScheduledTask> 
// Key format: `flag-${flagId}-var-${variableName}`
const activeCronTasks = new Map();

/**
 * Starts scheduling jobs for a flag's variables when its isActive is true.
 */
export const startFlagScheduler = async (flag) => {
    try {
        if (!flag._id) return;
        
        const db = await connectToMongoDB();
        // Look for mappings directly in the flag.flagVariables array
        const mappings = flag.flagVariables || [];

        for (const mapping of mappings) {
            if (!mapping.frequency) continue;
            
            // Parse frequency into cron format
            const repeatOptions = parseFrequency(mapping.frequency);
            const cronPattern = repeatOptions.pattern;
            
            const jobKey = `flag-${flag._id}-var-${mapping.variableName}`;
            
            // If already scheduled, stop it first
            if (activeCronTasks.has(jobKey)) {
                activeCronTasks.get(jobKey).stop();
                activeCronTasks.delete(jobKey);
            }
            
            // Schedule the new job
            const task = cron.schedule(cronPattern, async () => {
                const data = {
                    flagId: flag._id.toString(),
                    variableName: mapping.variableName,
                    attributeId: mapping.attribute ? mapping.attribute.toString() : ''
                };
                await processFlagEvaluation(data);
            });
            
            activeCronTasks.set(jobKey, task);
        }
        console.log(`[startFlagScheduler] Scheduled ${mappings.length} variable jobs for flag: ${flag.flagName} having mapping ${JSON.stringify(flag.flagVariables)}`);
    } catch (err) {
        console.error(`[startFlagScheduler] Error starting scheduler for flag ${flag._id}:`, err);
    }
};

/**
 * Stops all variable jobs for a flag when deactivated or deleted.
 */
export const stopFlagScheduler = async (flagId) => {
    try {
        if (!flagId) return;

        const db = await connectToMongoDB();
        const flagCollectionName = process.env.FLAG_COLLECTION || 'Flags';
        
        let flagIdStr = flagId;
        if (typeof flagId === 'object' && flagId.toString) {
            flagIdStr = flagId.toString();
        }
        
        const flag = await db.collection(flagCollectionName).findOne({ 
            $or: [{ _id: new ObjectId(flagIdStr) }, { flagId: flagIdStr }] 
        });

        if (flag && flag.flagVariables) {
            for (const mapping of flag.flagVariables) {
                const jobKey = `flag-${flag._id.toString()}-var-${mapping.variableName}`;
                if (activeCronTasks.has(jobKey)) {
                    activeCronTasks.get(jobKey).stop();
                    activeCronTasks.delete(jobKey);
                }
            }
        } else {
             // Fallback: If flag not found, maybe search all tasks to see if they start with our ID
             for (const jobKey of activeCronTasks.keys()) {
                 if (jobKey.includes(`flag-${flagIdStr}`)) {
                     activeCronTasks.get(jobKey).stop();
                     activeCronTasks.delete(jobKey);
                 }
             }
        }

        // Delete cache for this flag
        await clearCacheForFlag(db, flagIdStr);

        console.log(`[stopFlagScheduler] Stopped all variable jobs for flagId: ${flagIdStr}`);
    } catch (err) {
        console.error(`[stopFlagScheduler] Error stopping scheduler for flagId ${flagId}:`, err);
    }
};

/**
 * Updates a flag scheduler by stopping and restarting it.
 */
export const updateFlagScheduler = async (flag) => {
    await stopFlagScheduler(flag._id || flag.flagId);
    await startFlagScheduler(flag);
};

/**
 * Initializes schedulers for all active flags on application boot.
 */
export const initAllFlagSchedulers = async () => {
    try {
        const db = await connectToMongoDB();
        const flagCollectionName = process.env.FLAG_COLLECTION || 'Flags';
        
        const activeFlags = await db.collection(flagCollectionName).find({ isActive: true }).toArray();
        console.log(`[initAllFlagSchedulers] Found ${activeFlags.length} active flags to schedule.`);
        
        for (const flag of activeFlags) {
            await startFlagScheduler(flag);
        }
    } catch (err) {
        console.error("[initAllFlagSchedulers] Error initializing flag schedulers:", err);
    }
};
