"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = __importDefault(require("express"));
const multer_1 = __importDefault(require("multer"));
const staff_controller_1 = require("../controllers/staff.controller");
const auth_middleware_1 = require("../middleware/auth.middleware");
const router = express_1.default.Router();
const upload = (0, multer_1.default)({ storage: multer_1.default.memoryStorage() });
// Get staff statistics
router.get('/stats', auth_middleware_1.authenticate, staff_controller_1.getStaffStats);
// Lightweight identity list for dropdowns / pickers (before /:id routes)
router.get('/options', auth_middleware_1.authenticate, staff_controller_1.getStaffOptions);
// Get unique filter options
router.get('/filters', auth_middleware_1.authenticate, staff_controller_1.getStaffFilters);
// Get all staff with optional filters
router.get('/', auth_middleware_1.authenticate, staff_controller_1.getAllStaff);
// Pending staff routes
router.get('/pending', auth_middleware_1.authenticate, (0, auth_middleware_1.requirePermission)('manageUsers'), staff_controller_1.getPendingStaff);
router.put('/pending/:id', auth_middleware_1.authenticate, (0, auth_middleware_1.requirePermission)('manageUsers'), staff_controller_1.resolvePendingStaff);
router.delete('/pending/:id', auth_middleware_1.authenticate, (0, auth_middleware_1.requirePermission)('manageUsers'), staff_controller_1.deletePendingStaff);
// Bulk actions
router.delete('/all', auth_middleware_1.authenticate, (0, auth_middleware_1.requirePermission)('manageUsers'), staff_controller_1.deleteAllStaff);
// Change a staff member's notch (distinct, audited HR action)
router.patch('/:id/notch', auth_middleware_1.authenticate, (0, auth_middleware_1.requirePermission)('manageSalarySettings'), staff_controller_1.updateStaffNotch);
// Update staff member
router.patch('/:id', auth_middleware_1.authenticate, (0, auth_middleware_1.requirePermission)('manageUsers'), staff_controller_1.updateStaff);
// Delete staff member
router.delete('/:id', auth_middleware_1.authenticate, (0, auth_middleware_1.requirePermission)('manageUsers'), staff_controller_1.deleteStaff);
// Exclude staff from current appraisal cycle
router.post('/:id/exclude', auth_middleware_1.authenticate, (0, auth_middleware_1.requirePermission)('manageUsers'), staff_controller_1.excludeFromCycle);
// Import staff from Excel
router.post('/import', auth_middleware_1.authenticate, (0, auth_middleware_1.requirePermission)('manageUsers'), upload.single('file'), staff_controller_1.importStaff);
// Bulk seed notch + initial leave-balance carryover for existing staff
router.post('/bulk-import-salary-data', auth_middleware_1.authenticate, (0, auth_middleware_1.requirePermission)('manageSalarySettings'), upload.single('file'), staff_controller_1.bulkImportSalaryData);
exports.default = router;
