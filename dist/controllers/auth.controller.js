"use strict";
var __awaiter = (this && this.__awaiter) || function (thisArg, _arguments, P, generator) {
    function adopt(value) { return value instanceof P ? value : new P(function (resolve) { resolve(value); }); }
    return new (P || (P = Promise))(function (resolve, reject) {
        function fulfilled(value) { try { step(generator.next(value)); } catch (e) { reject(e); } }
        function rejected(value) { try { step(generator["throw"](value)); } catch (e) { reject(e); } }
        function step(result) { result.done ? resolve(result.value) : adopt(result.value).then(fulfilled, rejected); }
        step((generator = generator.apply(thisArg, _arguments || [])).next());
    });
};
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.debugLogin = exports.getMe = exports.loginWithMicrosoft = exports.login = void 0;
const User_1 = __importDefault(require("../models/User"));
const jsonwebtoken_1 = __importDefault(require("jsonwebtoken"));
const bcryptjs_1 = __importDefault(require("bcryptjs"));
const audit_controller_1 = require("./audit.controller");
const JWT_SECRET = process.env.JWT_SECRET || "your-secret-key";
const login = (req, res) => __awaiter(void 0, void 0, void 0, function* () {
    try {
        console.log("Login attempt:", req.body);
        const { email, password } = req.body;
        const normalizedEmail = email.toLowerCase();
        // Find user
        let user;
        try {
            user = yield User_1.default.findOne({ email: normalizedEmail });
        }
        catch (dbError) {
            // Pass database errors to global error handler
            throw dbError;
        }
        if (!user) {
            return res.status(400).json({ error: "Invalid login credentials" });
        }
        // For initial dev/testing, if no password set, allow login (or use a default)
        // In production, ALWAYS check password
        if (user.password) {
            const isMatch = yield bcryptjs_1.default.compare(password, user.password);
            if (!isMatch) {
                return res.status(400).json({ error: "Invalid login credentials" });
            }
        }
        const token = jsonwebtoken_1.default.sign({ id: user._id.toString(), role: user.role }, JWT_SECRET, {
            expiresIn: "24h",
        });
        yield (0, audit_controller_1.createAuditLog)(user._id.toString(), "login", "User", user._id.toString(), `${user.email} signed in (password)`, undefined, { method: "password", ip: req.ip });
        res.send({ user, token });
    }
    catch (error) {
        res.status(500).send(error);
    }
});
exports.login = login;
// Microsoft Entra ID authentication
const loginWithMicrosoft = (req, res) => __awaiter(void 0, void 0, void 0, function* () {
    try {
        const { email, name, picture } = req.body;
        console.log("Login attempt:", req.body);
        if (!email) {
            return res.status(400).json({ error: "Email is required" });
        }
        // Find user by email
        const normalizedEmail = email.toLowerCase();
        let user;
        try {
            user = yield User_1.default.findOne({ email: normalizedEmail });
        }
        catch (dbError) {
            // Pass database errors to global error handler
            throw dbError;
        }
        if (user) {
            // User exists, update their details
            let updated = false;
            if (user.isFirstLogin) {
                user.isFirstLogin = false;
                updated = true;
            }
            if (picture && user.avatar !== picture) {
                user.avatar = picture;
                updated = true;
            }
            if (updated) {
                yield user.save();
            }
        }
        else {
            // User doesn't exist, return error
            return res.status(404).json({
                error: "User not found",
                message: "Your account has not been set up yet. Please contact HR."
            });
        }
        // Generate internal JWT
        const token = jsonwebtoken_1.default.sign({ id: user._id.toString(), role: user.role }, JWT_SECRET, {
            expiresIn: "24h",
        });
        yield (0, audit_controller_1.createAuditLog)(user._id.toString(), "login", "User", user._id.toString(), `${user.email} signed in (microsoft)`, undefined, { method: "microsoft", ip: req.ip });
        res.send({ user, token });
    }
    catch (error) {
        console.error("Microsoft Login Error:", error);
        res.status(500).json({ error: "Authentication failed" });
    }
});
exports.loginWithMicrosoft = loginWithMicrosoft;
const getMe = (req, res) => __awaiter(void 0, void 0, void 0, function* () {
    res.send(req.user);
});
exports.getMe = getMe;
// Debug login endpoint for development only
const debugLogin = (req, res) => __awaiter(void 0, void 0, void 0, function* () {
    try {
        // Only allow in development
        if (process.env.NODE_ENV === "production") {
            return res
                .status(403)
                .json({ error: "Debug login not available in production" });
        }
        const { role } = req.body;
        const targetRole = role || "super_admin";
        const email = targetRole === "employee" ? "employee@company.com" : "admin@company.com";
        // Find or create a test user
        let user;
        try {
            user = yield User_1.default.findOne({ email });
        }
        catch (dbError) {
            // Pass database errors to global error handler
            throw dbError;
        }
        if (!user) {
            if (targetRole === "employee") {
                user = yield User_1.default.create({
                    email: "employee@company.com",
                    firstName: "John",
                    lastName: "Doe",
                    role: "employee",
                    department: "Engineering",
                    division: "Technology",
                    grade: "Senior",
                    accessLevel: 1,
                    isFirstLogin: false,
                });
            }
            else {
                user = yield User_1.default.create({
                    email: "admin@company.com",
                    firstName: "System",
                    lastName: "Administrator",
                    role: "super_admin",
                    department: "IT",
                    division: "Corporate",
                    grade: "Executive",
                    accessLevel: 10,
                    isFirstLogin: false,
                });
            }
        }
        // Generate JWT token
        const token = jsonwebtoken_1.default.sign({ id: user._id.toString(), role: user.role }, JWT_SECRET, {
            expiresIn: "24h",
        });
        yield (0, audit_controller_1.createAuditLog)(user._id.toString(), "login", "User", user._id.toString(), `${user.email} signed in (debug)`, undefined, { method: "debug", ip: req.ip });
        res.send({ user, token });
    }
    catch (error) {
        console.error("Debug login error:", error);
        res.status(500).json({ error: "Debug login failed" });
    }
});
exports.debugLogin = debugLogin;
