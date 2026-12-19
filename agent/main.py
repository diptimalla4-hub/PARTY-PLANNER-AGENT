from contextlib import asynccontextmanager
import os
from pathlib import Path
from typing import Literal, Optional

from agno.agent import Agent
from agno.models.google import Gemini
from agno.tools.duckduckgo import DuckDuckGoTools
from ddgs import DDGS
from dotenv import load_dotenv
from fastapi import FastAPI, HTTPException
from pydantic import BaseModel, Field
import uvicorn

from unsplash_tool import search_design_photo, trigger_unsplash_download

ENV_PATH = Path(__file__).resolve().parent.parent / "backend" / ".env"
load_dotenv(ENV_PATH)

if os.getenv("GEMINI_API_KEY") and not os.getenv("GOOGLE_API_KEY"):
    os.environ["GOOGLE_API_KEY"] = os.environ["GEMINI_API_KEY"].strip()

AGENT_PORT = int(os.getenv("AGENT_PORT") or "8001")
DEFAULT_MODEL = os.getenv("AGENT_MODEL") or os.getenv("GEMINI_MODEL") or "gemini-3.1-flash-lite"


def _feature_status() -> dict[str, bool]:
    gemini_ready = bool((os.getenv("GOOGLE_API_KEY") or os.getenv("GEMINI_API_KEY") or "").strip())
    unsplash_ready = bool((os.getenv("UNSPLASH_ACCESS_KEY") or "").strip())
    return {
        "gemini": gemini_ready,
        "search": gemini_ready,
        "unsplash": unsplash_ready,
    }


def _log_startup() -> None:
    features = _feature_status()
    enabled = [name for name, active in features.items() if active]
    disabled = [name for name, active in features.items() if not active]
    print(f"Agno agent service starting on http://127.0.0.1:{AGENT_PORT}")
    print(f"Features enabled: {', '.join(enabled) or 'none'}")
    print(f"Features disabled: {', '.join(disabled) or 'none'}")


def build_agent(model_id: Optional[str] = None) -> Agent:
    return Agent(
        model=Gemini(id=model_id or DEFAULT_MODEL),
        tools=[DuckDuckGoTools(backend="auto"), search_design_photo],
        instructions=(
            "You are Poppy's research and design assistant. "
            "Use DuckDuckGo web search for party trends/venues and search_design_photo for Unsplash poster backgrounds."
        ),
        markdown=False,
    )


@asynccontextmanager
async def lifespan(_app: FastAPI):
    _log_startup()
    yield


app = FastAPI(title="Poppy Agno Service", lifespan=lifespan)


class SearchRequest(BaseModel):
    query: str = Field(min_length=2, max_length=200)
    max_results: int = Field(default=5, ge=1, le=10)


class UnsplashSearchRequest(BaseModel):
    query: str = Field(min_length=2, max_length=200)
    orientation: Literal["portrait", "landscape", "squarish"] = "portrait"


class UnsplashDownloadRequest(BaseModel):
    downloadLocation: str = Field(min_length=10, max_length=500)


class AgentRunRequest(BaseModel):
    prompt: str = Field(min_length=1, max_length=2000)


@app.get("/health")
def health():
    features = _feature_status()
    return {"status": "ok", "model": DEFAULT_MODEL, "features": features}


@app.post("/search")
def search_web(body: SearchRequest):
    results = list(DDGS().text(body.query, max_results=body.max_results))
    return {"query": body.query, "results": results}


@app.post("/unsplash/search")
def unsplash_search(body: UnsplashSearchRequest):
    try:
        return search_design_photo(body.query, body.orientation)
    except Exception as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc


@app.post("/unsplash/download")
def unsplash_download(body: UnsplashDownloadRequest):
    try:
        triggered = trigger_unsplash_download(body.downloadLocation)
        return {"triggered": triggered}
    except Exception as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc


@app.post("/agent/run")
def run_agent(body: AgentRunRequest):
    if not _feature_status()["gemini"]:
        raise HTTPException(status_code=503, detail="GEMINI_API_KEY is not configured in backend/.env.")
    try:
        agent = build_agent()
        response = agent.run(body.prompt)
        return {"content": str(getattr(response, "content", response) or "")}
    except Exception as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc


if __name__ == "__main__":
    uvicorn.run(app, host="127.0.0.1", port=AGENT_PORT)
