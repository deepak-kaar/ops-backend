import express from 'express';
import { connectToMongoDB } from '../../config/connection.js';

const router = express.Router();

// Default metrics configuration
const defaultMetrics = {
  errorRate: {
    healthy: { max: 1, unit: '%' },
    warning: { min: 1, max: 5, unit: '%' },
    critical: { min: 5, unit: '%' }
  },
  recentErrors: {
    healthy: { max: 10, unit: 'count' },
    warning: { min: 10, max: 50, unit: 'count' },
    critical: { min: 50, unit: 'count' }
  },
  securityEvents: {
    healthy: { max: 5, unit: 'count' },
    warning: { min: 5, max: 20, unit: 'count' },
    critical: { min: 20, unit: 'count' }
  },
  databaseHealth: {
    healthy: { min: 95, unit: '%' },
    warning: { min: 80, max: 95, unit: '%' },
    critical: { max: 80, unit: '%' }
  },
  connectionPool: {
    healthy: { max: 70, unit: '%' },
    warning: { min: 70, max: 90, unit: '%' },
    critical: { min: 90, unit: '%' }
  },
  cpuUsage: {
    healthy: { max: 60, unit: '%' },
    warning: { min: 60, max: 85, unit: '%' },
    critical: { min: 85, unit: '%' }
  },
  memoryUsage: {
    healthy: { max: 70, unit: '%' },
    warning: { min: 70, max: 90, unit: '%' },
    critical: { min: 90, unit: '%' }
  },
  queryPerformance: {
    healthy: { max: 2000, unit: 'ms' },
    warning: { min: 2000, max: 5000, unit: 'ms' },
    critical: { min: 5000, unit: 'ms' }
  }
};

// Get metrics configuration
router.get('/config', async (req, res) => {
  try {
    const db = await connectToMongoDB();
    
    let config = await db.collection('Log_Metrics').findOne({ type: 'thresholds' });
    
    if (!config) {
      config = {
        type: 'thresholds',
        metrics: defaultMetrics,
        createdAt: new Date(),
        updatedAt: new Date()
      };
      await db.collection('Log_Metrics').insertOne(config);
    }
    
    res.json({ success: true, data: config.metrics });
  } catch (error) {
    console.error('Error fetching metrics config:', error);
    res.status(500).json({ error: 'Failed to fetch metrics configuration' });
  }
});

// Update metrics configuration
router.put('/config', async (req, res) => {
  try {
    const { metrics } = req.body;
    const db = await connectToMongoDB();
    
    const result = await db.collection('Log_Metrics').updateOne(
      { type: 'thresholds' },
      { 
        $set: { 
          metrics,
          updatedAt: new Date()
        }
      },
      { upsert: true }
    );
    
    res.json({ success: true, message: 'Metrics configuration updated successfully' });
  } catch (error) {
    console.error('Error updating metrics config:', error);
    res.status(500).json({ error: 'Failed to update metrics configuration' });
  }
});

// Reset to default metrics
router.post('/config/reset', async (req, res) => {
  try {
    const db = await connectToMongoDB();
    
    // Delete old config and insert fresh defaults
    await db.collection('Log_Metrics').deleteOne({ type: 'thresholds' });
    
    const newConfig = {
      type: 'thresholds',
      metrics: defaultMetrics,
      createdAt: new Date(),
      updatedAt: new Date()
    };
    
    await db.collection('Log_Metrics').insertOne(newConfig);
    
    res.json({ success: true, message: 'Metrics reset to default', data: defaultMetrics });
  } catch (error) {
    console.error('Error resetting metrics:', error);
    res.status(500).json({ error: 'Failed to reset metrics' });
  }
});

// Evaluate system status based on current metrics
router.get('/evaluate', async (req, res) => {
  try {
    const db = await connectToMongoDB();
    
    const config = await db.collection('Log_Metrics').findOne({ type: 'thresholds' });
    const thresholds = config?.metrics || defaultMetrics;
    
    const last24Hours = new Date(Date.now() - 24 * 60 * 60 * 1000);
    
    const [totalLogs, errorLogs, recentErrors, securityEvents] = await Promise.all([
      db.collection('ApplicationLogs').countDocuments({}),
      db.collection('ErrorLogs').countDocuments({}),
      db.collection('ErrorLogs').countDocuments({ timestamp: { $gte: last24Hours } }),
      db.collection('SecurityEvents').countDocuments({ timestamp: { $gte: last24Hours } })
    ]);
    
    const errorRate = totalLogs > 0 ? (errorLogs / totalLogs) * 100 : 0;
    
    const evaluation = {
      errorRate: {
        value: errorRate.toFixed(2),
        status: getStatus(errorRate, thresholds.errorRate)
      },
      recentErrors: {
        value: recentErrors,
        status: getStatus(recentErrors, thresholds.recentErrors)
      },
      securityEvents: {
        value: securityEvents,
        status: getStatus(securityEvents, thresholds.securityEvents)
      }
    };
    
    const overallStatus = getOverallStatus(evaluation);
    
    res.json({ success: true, evaluation, overallStatus });
  } catch (error) {
    console.error('Error evaluating metrics:', error);
    res.status(500).json({ error: 'Failed to evaluate metrics' });
  }
});

function getStatus(value, threshold) {
  if (threshold.healthy.max !== undefined && value <= threshold.healthy.max) {
    return 'HEALTHY';
  }
  if (threshold.healthy.min !== undefined && value >= threshold.healthy.min) {
    return 'HEALTHY';
  }
  if (threshold.critical.min !== undefined && value >= threshold.critical.min) {
    return 'CRITICAL';
  }
  if (threshold.critical.max !== undefined && value <= threshold.critical.max) {
    return 'CRITICAL';
  }
  return 'WARNING';
}

function getOverallStatus(evaluation) {
  const statuses = Object.values(evaluation).map(e => e.status);
  if (statuses.includes('CRITICAL')) return 'CRITICAL';
  if (statuses.includes('WARNING')) return 'WARNING';
  return 'HEALTHY';
}

export default router;
