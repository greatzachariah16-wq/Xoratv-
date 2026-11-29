import { useEffect, useState } from "react";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { Film, Search as SearchIcon } from "lucide-react";
import { searchQuery } from "@/lib/api";
import { AppShell } from "@/components/xora/AppShell";
import { PostCard } from "@/components/xora/PostCard";
import { UserAvatar } from "@/components/xora/UserAvatar";
import { EmptyState } from "@/components/xora/EmptyState";
import { FeedSkeleton } from "@/components/xora/Skeletons";

type MovieSearchResult = {
  id: string;
  title: string;
  year?: number;
  genre?: string;
  description?: string;
  thumbnailUrl?: string;
};

type MovieSearchResponse = {
  ok?: boolean;
  results?: MovieSearchResult[];
  error?: string;
};

export const Route = createFileRoute("/search")({
  head: () => ({
    meta: [
      { title: "Search — Xora" },
      { name: "description", content: "Search Xora for creators, movies, videos and lessons." },
      { property: "og:title", content: "Search — Xora" },
      { property: "og:description", content: "Find creators, movies, videos and lessons on Xora." },
    ],
  }),
  component: SearchPage,
});

function SearchPage() {
  const navigate = useNavigate();
  const [term, setTerm] = useState("");
  const [debouncedTerm, setDebouncedTerm] = useState("");
  const [selectingMovieId, setSelectingMovieId] = useState<string | null>(null);
  const [movieSelectionError, setMovieSelectionError] = useState("");

  useEffect(() => {
    const handler = setTimeout(() => {
      setDebouncedTerm(term.trim());
    }, 300);
    return () => clearTimeout(handler);
  }, [term]);

  const { data, isFetching } = useQuery(searchQuery(debouncedTerm));
  // Use the same TMDB-backed X-Series search API for movie discovery from the global search page.
  const {
    data: movieData,
    isFetching: isMovieSearchFetching,
    error: movieSearchError,
  } = useQuery({
    queryKey: ["global-tmdb-movie-search", debouncedTerm],
    enabled: debouncedTerm.length >= 2,
    staleTime: 30_000,
    retry: false,
    queryFn: async (): Promise<MovieSearchResponse> => {
      const params = new URLSearchParams({ q: debouncedTerm, page: "1" });
      const response = await fetch("/api/xtv-series/search?" + params.toString(), {
        credentials: "same-origin",
        cache: "no-store",
      });
      const result = await response.json().catch(() => null) as MovieSearchResponse | null;
      if (!response.ok || !result?.ok) {
        throw new Error(result?.error || "Movie search is temporarily unavailable.");
      }
      return result;
    },
  });

  const selectMovie = async (movie: MovieSearchResult) => {
    if (selectingMovieId) return;
    const tmdbId = Number(movie.id.replace(/^movie_/, ""));
    if (!Number.isSafeInteger(tmdbId) || tmdbId < 1) {
      setMovieSelectionError("This movie has an invalid catalogue ID. Please try another title.");
      return;
    }

    setSelectingMovieId(movie.id);
    setMovieSelectionError("");
    try {
      const response = await fetch("/api/xtv-series/select", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tmdbId, mediaType: "movie" }),
      });
      const result = await response.json().catch(() => null) as { ok?: boolean; error?: string } | null;
      if (!response.ok || !result?.ok) {
        throw new Error(result?.error || "This movie could not be prepared for XSeries.");
      }
      await navigate({ to: "/watch", search: { id: movie.id } });
    } catch (error) {
      setMovieSelectionError(error instanceof Error ? error.message : "This movie could not be opened.");
      setSelectingMovieId(null);
    }
  };

  const hasMovies = Boolean(movieData?.results?.length);
  const hasPeople = Boolean(data?.people.length);
  const hasPosts = Boolean(data?.posts.length);
  const hasAnyResults = hasMovies || hasPeople || hasPosts;

  return (
    <AppShell>
      <h1 className="font-display text-2xl font-semibold tracking-tight">Search</h1>
      <div className="relative mt-4">
        <SearchIcon
          className="pointer-events-none absolute left-3.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
          aria-hidden="true"
        />
        <input
          value={term}
          onChange={(e) => {
            setTerm(e.target.value);
            setMovieSelectionError("");
          }}
          placeholder="Creators, movies, videos, lessons…"
          aria-label="Search Xora"
          className="w-full rounded-full border border-input bg-surface py-3 pl-10 pr-4 text-sm outline-none focus:ring-2 focus:ring-ring"
        />
      </div>

      {term.trim().length < 2 ? (
        <div className="mt-10">
          <EmptyState
            icon={SearchIcon}
            title="Search Xora"
            description="Type at least two characters to find creators, movies, videos and lessons."
          />
        </div>
      ) : isFetching && !data && isMovieSearchFetching && !movieData ? (
        <div className="mt-6">
          <FeedSkeleton count={2} />
        </div>
      ) : (
        <div className="mt-6 space-y-8">
          {isMovieSearchFetching && !movieData ? (
            <p className="text-xs text-muted-foreground" role="status">Searching movie titles…</p>
          ) : null}

          {movieSearchError ? (
            <p className="rounded-xl border border-destructive/20 bg-destructive/5 p-3 text-sm text-muted-foreground" role="alert">
              {movieSearchError instanceof Error ? movieSearchError.message : "Movie search is temporarily unavailable."}
            </p>
          ) : null}

          {hasMovies ? (
            <section>
              <h2 className="mb-3 text-sm font-semibold uppercase tracking-wide text-muted-foreground">
                Movies
              </h2>
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                {movieData?.results?.map((movie) => (
                  <button
                    key={movie.id}
                    type="button"
                    onClick={() => void selectMovie(movie)}
                    disabled={Boolean(selectingMovieId)}
                    className="group min-w-0 overflow-hidden rounded-2xl border border-border bg-surface text-left shadow-sm transition hover:-translate-y-0.5 hover:shadow-card disabled:cursor-wait disabled:opacity-60"
                    aria-label={"Open " + movie.title}
                  >
                    <div className="aspect-[2/3] overflow-hidden bg-secondary">
                      {movie.thumbnailUrl ? (
                        <img
                          src={movie.thumbnailUrl}
                          alt=""
                          loading="lazy"
                          className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
                        />
                      ) : (
                        <div className="flex h-full items-center justify-center text-muted-foreground">
                          <Film className="size-8" aria-hidden="true" />
                        </div>
                      )}
                    </div>
                    <span className="block min-w-0 p-3">
                      <span className="block truncate text-sm font-semibold">{movie.title}</span>
                      <span className="mt-1 block truncate text-xs text-muted-foreground">
                        {[movie.year, movie.genre].filter(Boolean).join(" · ") || "Movie"}
                      </span>
                      {selectingMovieId === movie.id ? (
                        <span className="mt-2 block text-xs font-semibold text-primary" role="status">Preparing movie…</span>
                      ) : null}
                    </span>
                  </button>
                ))}
              </div>
            </section>
          ) : null}

          {movieSelectionError ? (
            <p className="text-sm text-destructive" role="alert">{movieSelectionError}</p>
          ) : null}

          {hasPeople ? (
            <section>
              <h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-muted-foreground">
                People
              </h2>
              <div className="space-y-1">
                {data?.people.map((person) => (
                  <Link
                    key={person.id}
                    to="/profile/$username"
                    params={{ username: person.username }}
                    className="press flex items-center gap-3 rounded-xl border border-border bg-surface p-3 hover:bg-secondary"
                  >
                    <UserAvatar path={person.avatar_url} name={person.display_name} size={40} />
                    <span className="min-w-0">
                      <span className="block truncate text-sm font-semibold">
                        {person.display_name || person.username}
                      </span>
                      <span className="block truncate text-xs text-muted-foreground">
                        @{person.username}
                      </span>
                    </span>
                  </Link>
                ))}
              </div>
            </section>
          ) : null}

          {hasPosts ? (
            <section>
              <h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-muted-foreground">
                Videos and posts
              </h2>
              <div className="space-y-4">
                {data?.posts.map((post) => (
                  <PostCard key={post.id} post={post} />
                ))}
              </div>
            </section>
          ) : null}

          {!hasAnyResults && !isFetching && !isMovieSearchFetching && !movieSearchError ? (
            <EmptyState
              icon={SearchIcon}
              title="No results"
              description={`Nothing matched "${term}". Try a different word.`}
            />
          ) : null}
        </div>
      )}
    </AppShell>
  );
}
