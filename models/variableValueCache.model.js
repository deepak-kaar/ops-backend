import { ObjectId } from 'mongodb';

export const VARIABLE_VALUE_CACHE_COLLECTION = 'VariableValueCache';

export const createVariableValueCacheSchema = async (db) => {
    try {
        await db.createCollection(VARIABLE_VALUE_CACHE_COLLECTION);
        await db.collection(VARIABLE_VALUE_CACHE_COLLECTION).createIndex(
            { flagId: 1, variableName: 1 },
            { unique: true }
        );
        console.log(`[Schema] Initialized ${VARIABLE_VALUE_CACHE_COLLECTION} collection and indexes.`);
    } catch (err) {
        if (err.code !== 48) { // 48 is NamespaceExists
            console.error(`[Schema] Error creating ${VARIABLE_VALUE_CACHE_COLLECTION}:`, err);
        }
    }
};

/**
 * Upserts a variable value into the cache
 */
export const upsertVariableValueCache = async (db, cacheData) => {
    try {
        const result = await db.collection(VARIABLE_VALUE_CACHE_COLLECTION).findOneAndUpdate(
            { 
                flagId: cacheData.flagId.toString(), 
                variableName: cacheData.variableName 
            },
            {
                $set: {
                    flagId: cacheData.flagId.toString(),
                    variableName: cacheData.variableName,
                    mappingId: cacheData.mappingId ? cacheData.mappingId.toString() : null,
                    latestValue: cacheData.latestValue,
                    fetchedAt: new Date(cacheData.fetchedAt || Date.now()),
                    attributeID: cacheData.attributeID
                }
            },
            { upsert: true, returnDocument: 'after' }
        );
        return result.value || result;
    } catch (err) {
        console.error("Error upserting VariableValueCache:", err);
        throw err;
    }
};

export const getCachedValuesForFlag = async (db, flagId) => {
    try {
        return await db.collection(VARIABLE_VALUE_CACHE_COLLECTION).find({ flagId: flagId.toString() }).toArray();
    } catch (err) {
        console.error("Error fetching cached values:", err);
        throw err;
    }
};

export const clearCacheForFlag = async (db, flagId) => {
    try {
        await db.collection(VARIABLE_VALUE_CACHE_COLLECTION).deleteMany({ flagId: flagId.toString() });
    } catch (err) {
        console.error("Error clearing cached values:", err);
        throw err;
    }
};
