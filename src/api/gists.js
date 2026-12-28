import axios from "axios";
import { gistBackendUrl as baseUrl } from "../config";
import { supabase } from "./supabase";

export const SHARE_FILENAME = "share.json";
export const VERSION_FILENAME = "versionned.json";

const description = "drawDB diagram";

export async function create(filename, content) {
  if (supabase) {
    const { data, error } = await supabase
      .from("shared_diagrams")
      .insert({
        filename,
        description,
        content:
          typeof content === "string" ? content : JSON.stringify(content),
      })
      .select("id")
      .single();

    if (error) throw error;
    return data.id;
  }

  const res = await axios.post(`${baseUrl}/gists`, {
    public: false,
    filename,
    description,
    content,
  });

  return res.data.data.id;
}

export async function patch(gistId, filename, content) {
  if (supabase) {
    if (content === undefined || content === null) {
      const { error } = await supabase
        .from("shared_diagrams")
        .delete()
        .eq("id", gistId);
      if (error) throw error;
      return true;
    }

    const { error } = await supabase
      .from("shared_diagrams")
      .update({
        filename,
        content:
          typeof content === "string" ? content : JSON.stringify(content),
        updated_at: new Date().toISOString(),
      })
      .eq("id", gistId);

    if (error) throw error;
    return false;
  }

  const { data } = await axios.patch(`${baseUrl}/gists/${gistId}`, {
    filename,
    content,
  });

  return data.deleted;
}

export async function del(gistId) {
  if (supabase) {
    const { error } = await supabase
      .from("shared_diagrams")
      .delete()
      .eq("id", gistId);
    if (error) throw error;
    return;
  }

  await axios.delete(`${baseUrl}/gists/${gistId}`);
}

export async function get(gistId) {
  if (supabase) {
    const { data, error } = await supabase
      .from("shared_diagrams")
      .select("id, filename, description, content, created_at, updated_at")
      .eq("id", gistId)
      .single();

    if (error) throw error;
    return {
      data: {
        id: data.id,
        description: data.description,
        files: {
          [data.filename || SHARE_FILENAME]: {
            content: data.content,
          },
        },
        created_at: data.created_at,
        updated_at: data.updated_at,
      },
    };
  }

  const res = await axios.get(`${baseUrl}/gists/${gistId}`);

  return res.data;
}

export async function getCommits(gistId, perPage = 20, page = 1) {
  if (supabase) {
    return { data: [] };
  }

  const res = await axios.get(`${baseUrl}/gists/${gistId}/commits`, {
    params: {
      per_page: perPage,
      page,
    },
  });

  return res.data;
}

export async function getVersion(gistId, sha) {
  if (supabase) {
    return get(gistId);
  }

  const res = await axios.get(`${baseUrl}/gists/${gistId}/${sha}`);

  return res.data;
}

export async function getCommitsWithFile(
  gistId,
  file,
  limit = 10,
  cursor = null,
) {
  if (supabase) {
    return { data: [], nextCursor: null };
  }

  const res = await axios.get(
    `${baseUrl}/gists/${gistId}/file-versions/${file}`,
    {
      params: {
        limit,
        cursor,
      },
    },
  );

  return res.data;
}

export async function compare(gistId, file, versionA, versionB) {
  if (supabase) {
    return { data: { versionA: null, versionB: null } };
  }

  const res = await axios.get(
    `${baseUrl}/gists/${gistId}/file/${file}/compare/${versionA}/${versionB}`,
  );

  return res.data;
}
