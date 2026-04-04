import os
import requests

API_KEY = "AIzaSyApROOtmMjvtk7r1kcY8pGOKCYGKKgYdQA"

# Let's test standard Gemini 3.1 Pro and Flash Preview strings exactly as the user specified
models_to_test = [
    "gemini-3.1-pro",
    "gemini-3-flash-preview",
    "gemini-3.1-pro-preview",
    "gemini-2.5-pro-preview-03-25"
]

for model in models_to_test:
    url = f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent?key={API_KEY}"
    payload = {"contents": [{"parts": [{"text": "hi"}]}]}
    r = requests.post(url, json=payload)
    print(f"Model: {model} -> {r.status_code}")
    if r.status_code != 200:
        print(f"Error: {r.text[:200]}")
