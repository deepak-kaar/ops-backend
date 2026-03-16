import express from 'express';
import lockScreen from '../services/lockScreen.js';
const router = express.Router();

router.route('/createCategory').post(lockScreen.createCategory);
router.route('/getCategories').get(lockScreen.getCategories);
router.route('/getCategoriesByRole').post(lockScreen.getCategoriesByRole);
router.route('/updateFreezeForRole').post(lockScreen.updateFreezeForRole);
router.route('/getCategory/:id').get(lockScreen.getCategoryById);
router.route('/updateCategory/:id').post(lockScreen.updateCategory);
router.route('/deleteCategory/:id').delete(lockScreen.deleteCategory);
router.route('/mapAttributesToCategory/:id').post(lockScreen.mapAttributesToCategory);

export default router;
