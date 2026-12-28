"use client";

import { createContext, useContext } from "react";

// True inside the public demo (/demo). Panels use it to offer the sample jobs and to leave out
// settings that only mean something with a real account.
const DemoContext = createContext(false);
export const DemoProvider = DemoContext.Provider;
export const useDemo = () => useContext(DemoContext);
