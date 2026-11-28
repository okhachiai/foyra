-- Gemini (Google) comme fournisseur LLM supplémentaire.
ALTER TYPE "LlmProvider" ADD VALUE 'GEMINI';
ALTER TABLE "Household" ADD COLUMN "geminiApiKey" TEXT,
ADD COLUMN "geminiModel" TEXT;
