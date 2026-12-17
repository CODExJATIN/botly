import { createContext, useContext } from "react";

export const Session = createContext(null);
export const useUser = () => useContext(Session);
