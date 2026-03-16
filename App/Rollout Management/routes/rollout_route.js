import express from 'express';
import * as rollout from '../services/rollout.js';

const router = express.Router();

// Track a change
router.route('/track').post(rollout.trackChange);

// Get staged changes
router.route('/staged').get(rollout.getStagedChanges);

// Unstage a change
router.route('/unstage/:changeId').delete(rollout.unstageChange);

// Commit changes
router.route('/commit').post(rollout.commitChanges);

// Get commits
router.route('/commits').get(rollout.getCommits);

// Get committed changes (flattened)
router.route('/committed').get(rollout.getCommittedChanges);

// Rollback a change
router.route('/rollback/change/:changeId').delete(rollout.rollbackChange);

// Rollback a commit
router.route('/rollback/commit/:commitId').delete(rollout.rollbackCommit);

// Clear all staged changes
router.route('/clear').delete(rollout.clearAllStaged);

// Get all labels
router.route('/labels').get(rollout.getAllLabels);

// Create a new label
router.route('/labels').post(rollout.createLabel);

export default router;

