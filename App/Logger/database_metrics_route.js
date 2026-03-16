import express from 'express';
import { connectToMongoDB, getDbPoolMetrics, getDbHealthSnapshot } from '../../config/connection.js';
import { getSystemMetrics } from './systemMetrics.js';

const router = express.Router();

// GET /db/health - Database health snapshot
router.get('/db/health', async (req, res) => {
    try {
        const health = await getDbHealthSnapshot();
        res.json(health);
    } catch (error) {
        console.error('Error fetching database health:', error);
        res.status(500).json({
            status: 'DOWN',
            error: 'Failed to fetch database health'
        });
    }
});

// GET /db/pool - Connection pool metrics
router.get('/db/pool', async (req, res) => {
    try {
        const poolMetrics = getDbPoolMetrics();
        res.json(poolMetrics);
    } catch (error) {
        console.error('Error fetching pool metrics:', error);
        res.status(500).json({ error: 'Failed to fetch pool metrics' });
    }
});

// GET /system/cpu - CPU usage metrics
router.get('/system/cpu', (req, res) => {
    try {
        const metrics = getSystemMetrics();

        // Flatten structure for backward compatibility with frontend
        res.json({
            current: metrics.cpu.current,
            average5m: metrics.cpu.average5m,
            peak: metrics.cpu.peak5m,
            cores: metrics.cpu.cores,
            loadAverage: metrics.cpu.loadAverage,
            totalMemoryGB: metrics.memory.totalGB,
            freeMemoryGB: metrics.memory.freeGB,
            memoryUsagePercent: metrics.memory.usedPercent,
            uptimeSec: metrics.uptimeSec
        });
    } catch (error) {
        console.error('Error fetching CPU metrics:', error);
        res.status(500).json({ error: 'Failed to fetch CPU metrics' });
    }
});

// GET /db/analysis - Database query analysis and slow queries
router.get('/db/analysis', async (req, res) => {
    try {
        const db = await connectToMongoDB();
        const health = await getDbHealthSnapshot();

        // Get query performance thresholds from config
        let thresholds = { warning: 2000, critical: 5000 };
        try {
            const config = await db.collection('Log_Metrics').findOne({ type: 'thresholds' });
            if (config?.metrics?.queryPerformance) {
                thresholds = {
                    warning: config.metrics.queryPerformance.warning.min || 2000,
                    critical: config.metrics.queryPerformance.critical.min || 5000
                };
            }
        } catch (err) {
            console.log('Using default query thresholds');
        }

        // Get current operations (active queries)
        const adminDb = db.admin();
        let currentOps = [];
        try {
            const currentOpResult = await adminDb.command({ currentOp: 1 });
            currentOps = currentOpResult.inprog || [];
        } catch (err) {
            console.log('Could not fetch current operations:', err.message);
        }

        // Identify slow queries (execution time > 1000ms)
        const slowQueries = currentOps
            .filter(op => op.microsecs_running && op.microsecs_running > 1000000)
            .map(op => ({
                collection: op.ns || 'unknown',
                operation: op.op || 'unknown',
                executionTimeMs: Math.round(op.microsecs_running / 1000),
                timestamp: new Date(),
                query: JSON.stringify(op.command || {}).substring(0, 100)
            }));

        res.json({
            slowQueries,
            totalSlowQueries: slowQueries.length,
            currentOperations: currentOps.length,
            averageExecutionTime: slowQueries.length > 0 
                ? Math.round(slowQueries.reduce((sum, q) => sum + q.executionTimeMs, 0) / slowQueries.length)
                : 0,
            thresholds,
            status: health.status,
            latencyMs: health.latencyMs,
            timestamp: new Date()
        });

    } catch (err) {
        console.error('Database analysis error:', err);
        res.status(503).json({
            slowQueries: [],
            totalSlowQueries: 0,
            currentOperations: 0,
            averageExecutionTime: 0,
            thresholds: { warning: 2000, critical: 5000 },
            status: "DOWN",
            error: "Database analysis unavailable"
        });
    }
});


// GET /db/summary - Combined metrics for dashboard
let cachedCollectionStats = {
    totalCollections: 0,
    lastUpdated: 0
};

async function getCollectionSummary(db) {
    const now = Date.now();

    // Refresh every 5 minutes
    if (now - cachedCollectionStats.lastUpdated < 5 * 60 * 1000) {
        return cachedCollectionStats;
    }

    const collections = await db.listCollections().toArray();

    cachedCollectionStats = {
        totalCollections: collections.length,
        lastUpdated: now
    };

    return cachedCollectionStats;
}

router.get('/db/summary', async (req, res) => {
    try {
        const db = await connectToMongoDB();

        const [health, pool, analysis] = await Promise.all([
            getDbHealthSnapshot(),
            getDbPoolMetrics(),
            getCollectionSummary(db)
        ]);

        res.json({
            health,
            pool,
            analysis: {
                totalCollections: analysis.totalCollections
            },
            timestamp: new Date()
        });

    } catch (error) {
        console.error('Error fetching database summary:', error);
        res.status(503).json({
            status: "DOWN",
            error: 'Failed to fetch database summary'
        });
    }
});


export default router;
