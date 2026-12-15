import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import morgan from 'morgan';
import mongoose from 'mongoose';
import dotenv from 'dotenv';
import { auditTrail } from './middleware/audit-trail.middleware';

dotenv.config();

const app = express();
const PORT = Number(process.env.PORT ?? 8000);
const MONGODB_URI = process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/hr-appraisal';

import authRoutes from './routes/auth.routes';
import userRoutes from './routes/user.routes';
import periodRoutes from './routes/period.routes';
import staffRoutes from './routes/staff.routes';
import workflowRoutes from './routes/workflow.routes';
import templateRoutes from './routes/template.routes';
import appraisalRoutes from './routes/appraisal.routes';
import dashboardRoutes from './routes/dashboard.routes';
import roleRoutes from './routes/role.routes';
import notificationRoutes from './routes/notification.routes';
import auditRoutes from './routes/audit.routes';
import periodStaffAssignmentRoutes from './routes/periodStaffAssignment.routes';
import reportRoutes from './routes/report.routes';
import appraisalAdminEditRoutes from './routes/appraisal-admin-edit.routes';
import attendanceRoutes from './routes/attendance.routes';
import trainingRoutes from './routes/training.routes';
import leaveRequestRoutes from './routes/leaveRequest.routes';
import gradeRoutes from './routes/grade.routes';
import leaveBalanceRoutes from './routes/leaveBalance.routes';
import departmentRoutes from './routes/department.routes';
import divisionRoutes from './routes/division.routes';
import unitRoutes from './routes/unit.routes';
import jobRoleRoutes from './routes/jobRole.routes';
import achievementRoutes from './routes/achievement.routes';
import { errorHandler, checkDatabaseConnection } from './middleware/error.middleware';
import { configureCloudinary } from './config/cloudinary';

const cloudinaryConfigured = configureCloudinary();
if (cloudinaryConfigured) {
  console.log('Cloudinary configured for attendance photo uploads.');
} else {
  console.warn(
    'Cloudinary is not configured. Set CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, CLOUDINARY_API_SECRET.'
  );
}

// Middleware
app.use((req, res, next) => {
  console.log(`[${new Date().toISOString()}] ${req.method} ${req.url}`);
  next();
});
app.use(cors());
// app.use(helmet());
app.use(morgan('dev'));
app.use(express.json());
app.use(auditTrail);

// Routes
app.use('/api/auth', authRoutes);
app.use('/api/users', userRoutes);
app.use('/api/periods', periodRoutes);
app.use('/api/staff', staffRoutes);
app.use('/api/workflows', workflowRoutes);
app.use('/api/templates', templateRoutes);
// Admin edit routes must come BEFORE main appraisal routes for proper route matching
app.use('/api/appraisals', appraisalAdminEditRoutes);
app.use('/api/appraisals', appraisalRoutes);
app.use('/api/dashboard', dashboardRoutes);
app.use('/api/roles', roleRoutes);
app.use('/api/notifications', notificationRoutes);
app.use('/api/audit', auditRoutes);
app.use('/api', periodStaffAssignmentRoutes);
app.use('/api/reports', reportRoutes);
app.use('/api/attendance', attendanceRoutes);
app.use('/api/training', trainingRoutes);
app.use('/api/leave-requests', leaveRequestRoutes);
app.use('/api/grades', gradeRoutes);
app.use('/api/leave-balances', leaveBalanceRoutes);
app.use('/api/departments', departmentRoutes);
app.use('/api/divisions', divisionRoutes);
app.use('/api/units', unitRoutes);
app.use('/api/job-roles', jobRoleRoutes);
app.use('/api/achievements', achievementRoutes);

app.get('/', (req, res) => {
  res.json({ message: 'HR Appraisal System API is running' });
});

// Health check endpoint
app.get('/api/health', (req, res) => {
  const dbConnected = checkDatabaseConnection();
  res.status(dbConnected ? 200 : 503).json({
    status: dbConnected ? 'healthy' : 'unhealthy',
    database: dbConnected ? 'connected' : 'disconnected',
    timestamp: new Date().toISOString()
  });
});

import { seedRoles } from './controllers/role.controller';
import { startAttendanceReminderScheduler } from './services/attendance-reminder.scheduler';
import { startAppraisalStartScheduler } from './services/appraisal-start.scheduler';

// ...

// Database Connection
// Database Connection Handling

// Handle uncaught exceptions to prevent immediate hard crash without logging
process.on('uncaughtException', (err) => {
  console.error('UNCAUGHT EXCEPTION! 💥', err.name, err.message);
  console.error(err);
  // In production, you might want to exit: process.exit(1); 
  // But for resilience against transient DB errors, logging might be preferred if the process is stable.
});

process.on('unhandledRejection', (err: any) => {
  console.error('UNHANDLED REJECTION! 💥', err.name, err.message);
  // Ideally, close server and exit, but for now we log strictly.
});

// Mongoose connection events
mongoose.connection.on('connected', () => {
  console.log('Mongoose connection established');
});

mongoose.connection.on('error', (err) => {
  console.error('Mongoose connection error:', err);
  // Check if it's a temporary network issue vs fatal
});

mongoose.connection.on('disconnected', () => {
  console.log('Mongoose connection disconnected');
});

// Connect
const mongooseOptions = {
    serverSelectionTimeoutMS: 30000, 
    socketTimeoutMS: 45000, 
    maxPoolSize: 10, 
    family: 4, 
    autoIndex: false 
};

// Start server regardless of DB connection status
const server = app.listen(PORT, () => {
  console.log(`Server is running on port ${PORT}`);
});

server.on('error', (error: NodeJS.ErrnoException) => {
  if (error.code === 'EADDRINUSE') {
    console.error(`Server failed to start: port ${PORT} is already in use.`);
    return;
  }

  if (error.code === 'EACCES' || error.code === 'EPERM') {
    console.error(`Server failed to start: insufficient permission to bind on port ${PORT}.`);
    return;
  }

  console.error('Server failed to start:', error);
});

// Global error handler - MUST be after all routes
app.use(errorHandler);

// Connect to MongoDB (async, non-blocking)
mongoose
  .connect(MONGODB_URI, mongooseOptions)
  .then(async () => {
    console.log('MongoDB connected successfully');
    // Seed roles on startup
    try {
      await seedRoles();
    } catch (err) {
      console.error('Error seeding roles:', err);
    }

    // Must start after the DB is up: the scheduler builds indexes and queries on every tick.
    try {
      await startAttendanceReminderScheduler();
    } catch (err) {
      console.error('Error starting attendance reminder scheduler:', err);
    }

    try {
      startAppraisalStartScheduler();
    } catch (err) {
      console.error('Error starting appraisal start scheduler:', err);
    }
  })
  .catch((err) => {
    console.error('Initial MongoDB connection error:', err);
    console.warn('⚠️  Server is running but database is unavailable. API requests will return 503.');
  });

// Auto-reconnect on disconnection
mongoose.connection.on('disconnected', () => {
  console.warn('MongoDB disconnected. Attempting to reconnect...');
});

mongoose.connection.on('reconnected', () => {
  console.log('MongoDB reconnected successfully');
});

export default app;
