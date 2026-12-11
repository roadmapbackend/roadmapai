from typing import Optional
from pydantic_settings import BaseSettings, SettingsConfigDict

class Settings(BaseSettings):
    PROJECT_NAME: str = "Daari Adaptive Learning Platform"
    API_V1_STR: str = "/api/v1"
    
    # Supabase Configuration
    SUPABASE_URL: str = "https://your-project.supabase.co"
    SUPABASE_SERVICE_ROLE_KEY: str = "your-supabase-service-role-key"
    SUPABASE_ANON_KEY: Optional[str] = None
    SUPABASE_JWT_SECRET: Optional[str] = None
    
    # LLM Provider Keys
    OPENAI_API_KEY: Optional[str] = None
    ANTHROPIC_API_KEY: Optional[str] = None
    GOOGLE_API_KEY: Optional[str] = None
    GROQ_API_KEY: Optional[str] = None
    GEMINI_MODEL: str = "gemini-2.0-flash"
    
    # Upper bounds on outside calls, so a stuck one can never hang forever
    LLM_TIMEOUT_SECONDS: float = 45
    DB_TIMEOUT_SECONDS: int = 15

    # Agent Guardrails & Token Limits
    MAX_LOOP_ITERATIONS: int = 15
    DEFAULT_MONTHLY_TOKEN_BUDGET: int = 250000
    PRO_MONTHLY_TOKEN_BUDGET: int = 2500000
    
    # Payments (Google Pay / UPI via Razorpay)
    RAZORPAY_KEY_ID: Optional[str] = None
    RAZORPAY_KEY_SECRET: Optional[str] = None
    RAZORPAY_WEBHOOK_SECRET: Optional[str] = None
    FRONTEND_URL: str = "http://localhost:3000"
    RISK_HASH_PEPPER: Optional[str] = None

    # Allowed CORS origins (comma-separated or JSON list in env; never wildcard in production)
    CORS_ORIGINS: list[str] = ["http://localhost:3000", "http://127.0.0.1:3000"]

    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore"
    )

settings = Settings()
