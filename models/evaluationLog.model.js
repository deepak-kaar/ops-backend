export const EVALUATION_LOG_COLLECTION = 'EvaluationLogs';

export const createEvaluationLogSchema = async (db) => {
    try {
        await db.createCollection(EVALUATION_LOG_COLLECTION);
    } catch (err) {
        if (err.code !== 48) { // 48 is NamespaceExists
            console.error(`[Schema] Error creating ${EVALUATION_LOG_COLLECTION}:`, err);
        }
    }
};

export const createEvaluationLog = async (db, logData) => {
    try {
        const schema = {
            flagId: logData.flagId.toString(),
            variableName: logData.variableName,
            triggerFrequency: logData.triggerFrequency,
            resolvedContext: logData.resolvedContext || {},
            conditionResult: logData.conditionResult,
            missingVariables: logData.missingVariables || [],
            evaluatedAt: new Date(logData.evaluatedAt || Date.now())
        };

        const result = await db.collection(EVALUATION_LOG_COLLECTION).insertOne(schema);
        return { _id: result.insertedId, ...schema };
    } catch (err) {
        console.error("Error creating EvaluationLog:", err);
    }
};
