import { Request, Response } from "express";
import User from "../models/User";
import jwt from "jsonwebtoken";
import bcrypt from "bcryptjs";
import { createAuditLog } from "./audit.controller";

const JWT_SECRET = process.env.JWT_SECRET || "your-secret-key";

export const login = async (req: Request, res: Response) => {
  try {
    console.log("Login attempt:", req.body);
    const { email, password } = req.body;
    const normalizedEmail = email.toLowerCase();
    
    // Find user
    let user;
    try {
      user = await User.findOne({ email: normalizedEmail });
    } catch (dbError) {
      // Pass database errors to global error handler
      throw dbError;
    }

    if (!user) {
      return res.status(400).json({ error: "Invalid login credentials" });
    }

    // For initial dev/testing, if no password set, allow login (or use a default)
    // In production, ALWAYS check password
    if (user.password) {
      const isMatch = await bcrypt.compare(password, user.password);
      if (!isMatch) {
        return res.status(400).json({ error: "Invalid login credentials" });
      }
    }

    const token = jwt.sign(
      { id: user._id.toString(), role: user.role },
      JWT_SECRET,
      {
        expiresIn: "24h",
      }
    );

    await createAuditLog(user._id.toString(), "login", "User", user._id.toString(), `${user.email} signed in (password)`, undefined, { method: "password", ip: req.ip });
    res.send({ user, token });
  } catch (error) {
    res.status(500).send(error);
  }
};

// Microsoft Entra ID authentication
export const loginWithMicrosoft = async (req: Request, res: Response) => {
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
      user = await User.findOne({ email: normalizedEmail });
    } catch (dbError) {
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
        await user.save();
      }
    } else {
      // User doesn't exist, return error
      return res.status(404).json({ 
        error: "User not found", 
        message: "Your account has not been set up yet. Please contact HR." 
      });
    }

    // Generate internal JWT
    const token = jwt.sign(
      { id: user._id.toString(), role: user.role },
      JWT_SECRET,
      {
        expiresIn: "24h",
      }
    );

    await createAuditLog(user._id.toString(), "login", "User", user._id.toString(), `${user.email} signed in (microsoft)`, undefined, { method: "microsoft", ip: req.ip });
    res.send({ user, token });
  } catch (error) {
    console.error("Microsoft Login Error:", error);
    res.status(500).json({ error: "Authentication failed" });
  }
};

export const getMe = async (req: any, res: Response) => {
  res.send(req.user);
};

// Debug login endpoint for development only
export const debugLogin = async (req: Request, res: Response) => {
  try {
    // Opt-in only: Azure doesn't set NODE_ENV, so a "production" check left this open.
    if (process.env.ALLOW_DEBUG_LOGIN !== "true") {
      return res.status(404).json({ error: "Not found" });
    }

    const { role } = req.body;
    const targetRole = role || "super_admin";
    const email =
      targetRole === "employee" ? "employee@company.com" : "admin@company.com";

    // Find or create a test user
    let user;
    try {
      user = await User.findOne({ email });
    } catch (dbError) {
      // Pass database errors to global error handler
      throw dbError;
    }

    if (!user) {
      if (targetRole === "employee") {
        user = await User.create({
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
      } else {
        user = await User.create({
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
    const token = jwt.sign(
      { id: user._id.toString(), role: user.role },
      JWT_SECRET,
      {
        expiresIn: "24h",
      }
    );

    await createAuditLog(user._id.toString(), "login", "User", user._id.toString(), `${user.email} signed in (debug)`, undefined, { method: "debug", ip: req.ip });
    res.send({ user, token });
  } catch (error) {
    console.error("Debug login error:", error);
    res.status(500).json({ error: "Debug login failed" });
  }
};
